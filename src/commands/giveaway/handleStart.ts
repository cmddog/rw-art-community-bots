import {
    type Attachment,
    ButtonBuilder,
    type ButtonInteraction,
    ButtonStyle,
    type ChatInputCommandInteraction,
    FileUploadBuilder,
    LabelBuilder,
    MessageFlags,
    ModalBuilder,
    PermissionFlagsBits,
    type RepliableInteraction,
    SectionBuilder,
} from 'discord.js';
import { db } from '../../db/client.js';
import { and, eq } from 'drizzle-orm';
import { giveaways, keyValue } from '../../db/schema.js';
import {
    buildContainer,
    buildTextDisplay,
    containerDisplay,
    daysToMillis,
    deferReply,
    fireAndForget,
    reply,
} from '../../utils.js';
import {
    giveawayContainer,
    sendGiveawayList,
    showModConfirmButtons,
} from '../../giveaways.utils.js';
import { logger } from '../../logger.js';
import { scheduleGiveawayAction } from '../../giveawayActionHandler.js';

const CONTENT_TYPE_EXTENSIONS: Record<string, string> = {
    'image/apng': '.apng',
    'image/avif': '.avif',
    'image/gif': '.gif',
    'image/jpeg': '.jpg',
    'image/jpg': '.jpg',
    'image/png': '.png',
    'image/svg+xml': '.svg',
    'image/webp': '.webp',
};

function getImageExtension(attachment: Attachment) {
    const contentType = attachment.contentType
        ?.split(';')[0]
        ?.trim()
        .toLowerCase();
    return (contentType && CONTENT_TYPE_EXTENSIONS[contentType]) || '.png';
}

export async function handleStart(
    interaction: ChatInputCommandInteraction | ButtonInteraction,
): Promise<unknown> {
    let uuid: string;

    if (interaction.isButton()) {
        const [, parsedUuid] = interaction.customId.split(':');
        uuid = parsedUuid!; // interactionCreate.ts is the only source that calls this with ButtonInteraction and already checks uuid
    } else {
        uuid = interaction.options.getString('id', true);
    }

    const giveaway = db.query.giveaways
        .findFirst({
            where: eq(giveaways.uuid, uuid),
        })
        .sync();

    if (!giveaway) {
        return reply(
            interaction,
            containerDisplay({
                text: 'The giveaway with that UUID no longer exists',
                color: 'error',
            }),
        );
    }

    if (giveaway.status !== 'pending') {
        return reply(
            interaction,
            containerDisplay({
                text: 'That giveaway has already started',
                color: 'error',
            }),
        );
    }

    const kv = db.query.keyValue
        .findFirst({
            where: eq(keyValue.key, 'giveawayChannelId'),
        })
        .sync();

    if (!kv) {
        return reply(
            interaction,
            containerDisplay({
                text: 'There is no giveaway channel set. Go bother a Moderator about it',
                color: 'error',
            }),
        );
    }

    let activeInteraction: RepliableInteraction = interaction;

    if (giveaway.creatorId !== interaction.user.id) {
        if (
            !interaction.memberPermissions?.has(
                PermissionFlagsBits.ManageMessages,
            )
        ) {
            return reply(
                interaction,
                containerDisplay({
                    text: "You can't start another user's giveaway",
                    color: 'error',
                }),
            );
        } else {
            const confirmReply = await showModConfirmButtons(
                interaction,
                'start',
            );
            if (!confirmReply) return;
            activeInteraction = confirmReply;
        }
    }

    const modalId = `giveaway-modal:${uuid}:${activeInteraction.id}`;
    const userId = activeInteraction.user.id;
    const modal = new ModalBuilder()
        .setCustomId(modalId)
        .setTitle('Start Giveaway')
        .addLabelComponents(
            new LabelBuilder()
                .setLabel('Images')
                .setDescription(
                    'Up to 10 images to add under your title/description',
                )
                .setFileUploadComponent(
                    new FileUploadBuilder()
                        .setCustomId('images')
                        .setMaxValues(10)
                        .setRequired(false),
                ),
        );

    await activeInteraction.showModal(modal);
    try {
        activeInteraction = await activeInteraction.awaitModalSubmit({
            time: 120_000,
            filter: (i) => i.customId === modalId && i.user.id === userId,
        });
    } catch {
        return;
    }

    const currentGiveaway = db.query.giveaways
        .findFirst({
            where: eq(giveaways.uuid, uuid),
        })
        .sync();

    if (!currentGiveaway) {
        return reply(
            activeInteraction,
            containerDisplay({
                text: 'The giveaway with that UUID no longer exists',
                color: 'error',
            }),
        );
    }

    if (currentGiveaway.status !== 'pending') {
        return reply(
            activeInteraction,
            containerDisplay({
                text: 'That giveaway has already started',
                color: 'error',
            }),
        );
    }

    const userCount = db.query.giveaways
        .findMany({
            where: and(
                eq(giveaways.creatorId, currentGiveaway.creatorId),
                eq(giveaways.status, 'active'),
            ),
        })
        .sync().length;
    if (userCount >= 10) {
        return reply(
            activeInteraction,
            containerDisplay({
                text: 'You may only have up to 10 running giveaways at once. Please wait until one has completed and try again',
                color: 'error',
            }),
        );
    }

    const uploadedFiles = activeInteraction.fields.getUploadedFiles('images');

    const attachments = uploadedFiles ? [...uploadedFiles.values()] : [];

    if (attachments.some((a) => !a.contentType?.startsWith('image/'))) {
        return reply(
            activeInteraction,
            containerDisplay({
                text: 'Only images are allowed as attachments',
                color: 'error',
            }),
        );
    }

    const imageNames = attachments.map(
        (attachment, index) => `image-${index}${getImageExtension(attachment)}`,
    );
    const imageUrls =
        imageNames.length > 0
            ? imageNames.map((name) => `attachment://${name}`)
            : null;
    const files = attachments.map((attachment, index) => ({
        attachment: attachment.url,
        name: imageNames[index]!,
    }));

    const channel = await interaction.guild?.channels
        .fetch(kv.value)
        .catch(() => null);

    if (!channel || !channel.isSendable()) {
        return reply(
            activeInteraction,
            containerDisplay({
                text: "The giveaway channel couldn't be found or is invalid. Please let a Moderator know",
            }),
        );
    }

    const endTime = Date.now() + daysToMillis(currentGiveaway.duration);

    await deferReply(activeInteraction);

    const message = await channel.send({
        flags: MessageFlags.IsComponentsV2,
        components: [
            giveawayContainer({
                started: true,
                ended: false,
                title: currentGiveaway.title,
                description: currentGiveaway.description ?? null,
                imageUrls,
                creatorId: currentGiveaway.creatorId,
                numberOfWinners: currentGiveaway.numberOfWinners,
                uuid: currentGiveaway.uuid,
                endTime,
                entries: 0,
                pingRoleId: currentGiveaway.pingRoleId,
                spoilImages: currentGiveaway.spoilImages,
            }),
        ],
        files,
    });

    logger.info(
        `[G] Giveaway announcement sent for ${currentGiveaway.title} (${currentGiveaway.uuid})`,
    );

    db.update(giveaways)
        .set({
            startTime: Date.now(),
            endTime,
            status: 'active',
            announcementMessageId: message.id,
            announcementMessageUrl: message.url,
            imageUrls: imageUrls ? JSON.stringify(imageUrls) : null,
        })
        .where(eq(giveaways.uuid, currentGiveaway.uuid))
        .run();

    logger.info(
        `[G] Database status for '${currentGiveaway.title}' updated to 'active'`,
    );

    scheduleGiveawayAction(currentGiveaway.uuid, endTime);

    fireAndForget(sendGiveawayList());

    return activeInteraction.editReply({
        components: [
            buildContainer({ color: 'primary' }).addSectionComponents(
                new SectionBuilder()
                    .addTextDisplayComponents(
                        buildTextDisplay('Giveaway successfully started'),
                    )
                    .setButtonAccessory(
                        new ButtonBuilder()
                            .setStyle(ButtonStyle.Link)
                            .setLabel('Jump')
                            .setURL(message.url),
                    ),
            ),
        ],
        flags: MessageFlags.IsComponentsV2,
    });
}

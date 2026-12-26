import {
    ButtonBuilder,
    ButtonStyle,
    type ChatInputCommandInteraction,
    MessageFlags,
    ModalSubmitInteraction,
    PermissionFlagsBits,
    type RepliableInteraction,
    SectionBuilder,
} from 'discord.js';
import type { GiveawayInput } from '../../types.js';
import { db } from '../../db/client.js';
import { and, eq } from 'drizzle-orm';
import { giveawayParticipants, giveaways, keyValue } from '../../db/schema.js';
import {
    buildContainer,
    buildTextDisplay,
    containerDisplay,
    daysToMillis,
    fireAndForget,
    reply,
} from '../../utils.js';
import {
    getEntries,
    getPingRoles,
    giveawayContainer,
    handleGiveawayModal,
    sendGiveawayList,
    showModConfirmButtons,
} from '../../giveaways.utils.js';
import { logger } from '../../logger.js';
import { scheduleGiveawayAction } from '../../giveawayActionHandler.js';

export async function handleEdit(
    interaction: ChatInputCommandInteraction,
): Promise<unknown> {
    const uuid = interaction.options.getString('id', true);
    const input: GiveawayInput = {
        title: interaction.options.getString('title'),
        duration: interaction.options.getInteger('duration'),
        numberOfWinners: interaction.options.getInteger('number-of-winners'),
        description: interaction.options.getString('description'),
        pingRoleId: interaction.options.getString('ping-role'),
        postCompletionMessage: interaction.options.getString(
            'post-completion-message',
        ),
        spoilImages: interaction.options.getBoolean('spoil-images') ?? null,
    };

    const giveawayQuery = db.query.giveaways.findFirst({
        where: eq(giveaways.uuid, uuid),
    });
    const giveaway = giveawayQuery.sync();

    if (!giveaway) {
        return reply(
            interaction,
            containerDisplay({
                text: 'There is no giveaway with that ID',
                color: 'error',
            }),
        );
    }

    const isMod = interaction.memberPermissions?.has(
        PermissionFlagsBits.ManageMessages,
    );

    if (giveaway.status !== 'pending') {
        if (!isMod) {
            return reply(
                interaction,
                containerDisplay({
                    text: "You can't edit a giveaway that's already started. If you need to do so anyway, please ask a Moderator",
                    color: 'error',
                }),
            );
        } else if (
            giveaway.status !== 'active' &&
            (input.duration || input.numberOfWinners)
        ) {
            return reply(
                interaction,
                containerDisplay({
                    text: "You can't edit the duration or number of winners of an ended giveaway",
                    color: 'error',
                }),
            );
        }
    }

    let activeInteraction: RepliableInteraction = interaction;

    if (/[\[\]:]/.test(input.title!)) {
        return reply(
            activeInteraction,
            containerDisplay({
                text:
                    'The title of a giveaway may not include square brackets or colons.' +
                    (input.description
                        ? ` If you want to copy it, here is the description you entered:\n>${input.description}`
                        : ''),
            }),
        );
    }

    if (giveaway.creatorId !== interaction.user.id) {
        if (!isMod) {
            return reply(
                interaction,
                containerDisplay({
                    text: 'You can only edit your own giveaways',
                    color: 'error',
                }),
            );
        } else {
            const confirmInteraction = await showModConfirmButtons(
                interaction,
                'edit',
            );
            if (!confirmInteraction) return;
            else activeInteraction = confirmInteraction;
            if (!giveawayQuery.sync())
                return activeInteraction.reply(
                    containerDisplay({
                        text: 'That giveaway no longer exists',
                        color: 'error',
                    }),
                );
        }
    }

    const noEdits = (): boolean =>
        Object.values(input).every((value) => value == null);

    if (noEdits()) {
        const modalResult = await handleGiveawayModal(
            activeInteraction,
            input,
            uuid,
            true,
        );
        if (!modalResult || !(modalResult instanceof ModalSubmitInteraction))
            return;
        activeInteraction = modalResult;
        if (!giveawayQuery.sync())
            return activeInteraction.reply(
                containerDisplay({
                    text: 'That giveaway no longer exists',
                    color: 'error',
                }),
            );
    }

    if (noEdits()) {
        return reply(
            activeInteraction,
            containerDisplay({ text: 'No edits were made' }),
        );
    }

    if (input.pingRoleId) {
        const roles = await getPingRoles();
        if (!roles.some((role) => role.id === input.pingRoleId)) {
            return reply(
                activeInteraction,
                containerDisplay({
                    text: 'The role you entered is invalid',
                    color: 'error',
                }),
            );
        }
    }

    const values = {
        ...input,
        ...(input.duration &&
            giveaway.status !== 'pending' && {
                endTime: giveaway.startTime! + daysToMillis(input.duration),
            }),
    };

    const updates = Object.fromEntries(
        Object.entries(values).filter(([, value]) => value != null),
    ) as Partial<typeof giveaways.$inferInsert>;

    db.update(giveaways).set(updates).where(eq(giveaways.uuid, uuid)).run();

    const updatedGiveaway = db.query.giveaways
        .findFirst({
            where: eq(giveaways.uuid, uuid),
        })
        .sync();

    if (!updatedGiveaway) {
        logger.warn(
            `[G] Updated giveaway ${uuid}, but failed to fetch it afterwards`,
        );
        return reply(
            activeInteraction,
            containerDisplay({
                text: 'Something went wrong while updating the giveaway. Tell Shiru to look at my logs',
                color: 'error',
            }),
        );
    }

    logger.info(
        `[G] Fields {${Object.keys(updates)}} updated in giveaway '${updatedGiveaway.title}' (${uuid})${interaction.user.id !== giveaway.creatorId ? ` by ${interaction.user.username} (${interaction.user.id})` : ''}`,
    );

    const imageUrls = updatedGiveaway.imageUrls
        ? JSON.parse(updatedGiveaway.imageUrls)
        : null;

    if (updatedGiveaway.status !== 'pending') {
        if (input.duration)
            scheduleGiveawayAction(
                updatedGiveaway.uuid,
                updatedGiveaway.endTime!,
            );

        const kv = db.query.keyValue
            .findFirst({ where: eq(keyValue.key, 'giveawayChannelId') })
            .sync();

        if (!kv) {
            return reply(
                activeInteraction,
                containerDisplay({
                    text: 'The database entry was edited, but the giveaway announcement was not, because the giveaway channel is not set',
                    color: 'error',
                }),
            );
        }

        await activeInteraction.deferReply();
        let message;
        try {
            const channel = await activeInteraction.guild?.channels
                .fetch(kv.value)
                .catch(() => null);

            if (!channel || !channel.isTextBased()) {
                return activeInteraction.editReply(
                    containerDisplay({
                        text: "The database entry was edited, but the giveaway announcement was not, because the giveaway channel couldn't be found or doesn't support messages",
                        color: 'error',
                    }),
                );
            }

            const winners = db
                .select({ userId: giveawayParticipants.userId })
                .from(giveawayParticipants)
                .where(
                    and(
                        eq(giveawayParticipants.giveawayId, giveaway.uuid),
                        eq(giveawayParticipants.won, true),
                    ),
                )
                .all()
                .map((row) => row.userId);

            const outcome =
                updatedGiveaway.status === 'ending' ||
                updatedGiveaway.status === 'completed'
                    ? { ended: true as const, winners }
                    : { ended: false as const };

            message = await channel.messages.fetch(
                updatedGiveaway.announcementMessageId!,
            );
            await message.edit({
                components: [
                    giveawayContainer({
                        ...updatedGiveaway,
                        ...outcome,
                        started: true,
                        imageUrls,
                        entries: getEntries(updatedGiveaway.uuid),
                        endTime: updatedGiveaway.endTime!,
                    }),
                ],
                flags: MessageFlags.IsComponentsV2,
            });
        } catch (error) {
            logger.error('[G] Failed to update giveaway announcement: ', error);

            return activeInteraction.editReply(
                containerDisplay({
                    text: 'The database entry was edited, but something went wrong while updating the giveaway announcement. Tell Shiru to look at my logs',
                    color: 'error',
                }),
            );
        }

        if (input.title != null && updatedGiveaway.status === 'active')
            fireAndForget(sendGiveawayList());

        return activeInteraction.editReply({
            components: [
                buildContainer({ color: 'primary' }).addSectionComponents(
                    new SectionBuilder()
                        .addTextDisplayComponents(
                            buildTextDisplay(
                                'Giveaway successfully updated and announcement message edited',
                            ),
                        )
                        .setButtonAccessory(
                            new ButtonBuilder()
                                .setStyle(ButtonStyle.Link)
                                .setLabel('Jump to announcement')
                                .setURL(message.url),
                        ),
                ),
            ],
            flags: MessageFlags.IsComponentsV2,
        });
    }

    return reply(activeInteraction, {
        components: [
            buildContainer({
                text: '## Giveaway successfully updated:',
                color: 'primary',
            }),
            giveawayContainer({
                ...updatedGiveaway,
                started: false,
                ended: false,
                imageUrls,
            }),
            ...(input.postCompletionMessage
                ? [
                      buildContainer({
                          text: `**Post Completion Message:** ${input.postCompletionMessage}`,
                      }),
                  ]
                : []),
        ],
        flags: MessageFlags.IsComponentsV2,
        allowedMentions: { parse: [] },
    });
}

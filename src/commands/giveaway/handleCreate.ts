import {
    type ChatInputCommandInteraction,
    MessageFlags,
    ModalSubmitInteraction,
} from 'discord.js';
import { randomUUID } from 'node:crypto';
import { db } from '../../db/client.js';
import { giveaways } from '../../db/schema.js';
import { buildContainer, containerDisplay, reply } from '../../utils.js';
import type { GiveawayInput } from '../../types.js';
import {
    giveawayContainer,
    handleGiveawayModal,
} from '../../giveaways.utils.js';
import { logger } from '../../logger.js';

export async function handleCreate(
    interaction: ChatInputCommandInteraction,
): Promise<unknown> {
    const attachment = interaction.options.getAttachment('image');
    const input: GiveawayInput = {
        title: interaction.options.getString('title')?.trim() ?? null,
        duration: interaction.options.getInteger('duration'),
        numberOfWinners: interaction.options.getInteger('number-of-winners'),
        description:
            interaction.options.getString('description')?.trim() ?? null,
        attachments: attachment ? [attachment] : null,
        postCompletionMessage:
            interaction.options.getString('post-completion-message')?.trim() ??
            null,
        spoilImages: interaction.options.getBoolean('spoil-images') ?? null,
    };

    const creatorId = interaction.user.id;
    const uuid = randomUUID();
    let activeInteraction:
        ChatInputCommandInteraction | ModalSubmitInteraction = interaction;

    if (!input.title || !input.duration || !input.numberOfWinners) {
        const modalResult = await handleGiveawayModal(interaction, input, uuid);
        if (!modalResult || !(modalResult instanceof ModalSubmitInteraction))
            return;
        activeInteraction = modalResult;
    }

    if (
        input.attachments &&
        input.attachments.some((a) => !a.contentType?.startsWith('image/'))
    ) {
        return reply(
            activeInteraction,
            containerDisplay({
                text: `**Only images are allowed as attachments.**\nIf you'd like to copy them, here are the title and description you entered:\n> ## ${input.title}\n> ${input.description ?? '[ no description ]'}`,
                color: 'error',
            }),
        );
    }

    const attachmentURLs = input.attachments?.map((a) => a.url) ?? null;

    db.insert(giveaways)
        .values({
            uuid,
            title: input.title!,
            duration: input.duration!,
            numberOfWinners: input.numberOfWinners!,
            description: input.description,
            imageUrls: attachmentURLs ? JSON.stringify(attachmentURLs) : null,
            postCompletionMessage: input.postCompletionMessage,
            spoilImages: input.spoilImages ?? false,
            creatorId,
            creationTime: Date.now(),
        })
        .run();

    logger.info(
        `[G] New giveaway '${input.title}' (${uuid}) inserted by ${interaction.user.username} (${interaction.user.id})`,
    );

    const giveaway = giveawayContainer({
        title: input.title!,
        description: input.description ?? null,
        imageUrls: attachmentURLs,
        creatorId,
        numberOfWinners: input.numberOfWinners!,
        uuid,
        started: false,
        ended: false,
        duration: input.duration!,
        spoilImages: input.spoilImages ?? false,
    });

    return reply(activeInteraction, {
        components: [
            buildContainer({
                text: '# Giveaway Successfully Created',
                color: 'primary',
            }),
            giveaway,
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

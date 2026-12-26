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
    getPingRoles,
    giveawayContainer,
    handleGiveawayModal,
} from '../../giveaways.utils.js';
import { logger } from '../../logger.js';
import { and, eq } from 'drizzle-orm';

export async function handleCreate(
    interaction: ChatInputCommandInteraction,
): Promise<unknown> {
    const input: GiveawayInput = {
        title: interaction.options.getString('title')?.trim() ?? null,
        duration: interaction.options.getInteger('duration'),
        numberOfWinners: interaction.options.getInteger('number-of-winners'),
        description:
            interaction.options.getString('description')?.trim() ?? null,
        pingRoleId: interaction.options.getString('ping-role'),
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

    const userCount = db.query.giveaways
        .findMany({
            where: and(
                eq(giveaways.creatorId, interaction.user.id),
                eq(giveaways.status, 'pending'),
            ),
        })
        .sync().length;
    if (userCount >= 50) {
        return reply(
            activeInteraction,
            containerDisplay({
                text: 'You may only have up to 50 pending giveaways at once. Please start or delete some and try again',
                color: 'error',
            }),
        );
    }

    db.insert(giveaways)
        .values({
            uuid,
            title: input.title!,
            duration: input.duration!,
            numberOfWinners: input.numberOfWinners!,
            description: input.description,
            imageUrls: null,
            pingRoleId: input.pingRoleId,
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
        imageUrls: null,
        pingRoleId: input.pingRoleId ?? null,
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

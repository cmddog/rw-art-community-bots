import {
    type ChatInputCommandInteraction,
    PermissionFlagsBits,
    type RepliableInteraction,
} from 'discord.js';
import { db } from '../../db/client.js';
import { eq } from 'drizzle-orm';
import { giveawayParticipants, giveaways } from '../../db/schema.js';
import {
    containerDisplay,
    reply,
    showConfirmContainer,
    shuffleArray,
} from '../../utils.js';
import { showModConfirmButtons } from '../../giveaways.utils.js';
import { rerollGiveaway } from '../../giveawayActionHandler.js';
import { logger } from '../../logger.js';

export async function handleReroll(
    interaction: ChatInputCommandInteraction,
): Promise<unknown> {
    const uuid = interaction.options.getString('id', true);
    const usersOption = interaction.options.getString('users');
    const users =
        usersOption !== null
            ? [...new Set(usersOption.split(',').map((u) => u.trim()))]
            : null;

    const g = db.query.giveaways
        .findFirst({
            where: eq(giveaways.uuid, uuid),
        })
        .sync();

    if (!g) {
        return reply(
            interaction,
            containerDisplay({
                text: 'There is no giveaway with that ID',
                color: 'error',
            }),
        );
    }

    let activeInteraction: RepliableInteraction = interaction;
    if (g.creatorId !== interaction.user.id) {
        if (
            !interaction.memberPermissions?.has(
                PermissionFlagsBits.ManageMessages,
            )
        ) {
            return reply(
                interaction,
                containerDisplay({
                    text: "You can't reroll another user's giveaway",
                    color: 'error',
                }),
            );
        } else {
            const confirm = await showModConfirmButtons(interaction, 'reroll');
            if (!confirm) return;
            activeInteraction = confirm;
        }
    }

    if (g.status !== 'completed' && g.status !== 'ending') {
        return reply(
            activeInteraction,
            containerDisplay({
                text: 'You cannot reroll a pending or running giveaway',
                color: 'error',
            }),
        );
    }

    const participantQuery = db.query.giveawayParticipants.findMany({
        where: eq(giveawayParticipants.giveawayId, uuid),
    });
    const participants = participantQuery.sync();
    const participantIds = participants.map((p) => p.userId);
    const winners = participants.filter((p) => p.won);
    const winnerIds = winners.map((w) => w.userId);
    const candidateIds = participantIds.filter((p) => !winnerIds.includes(p));

    if (winnerIds.length === 0) {
        return reply(
            activeInteraction,
            containerDisplay({
                text: "This giveaway doesn't have any winners to reroll",
                color: 'error',
            }),
        );
    }

    // Copy so the shuffle below can't mutate winnerIds, which the staleness
    // check inside the transaction still compares against
    let winnerIdsToReroll = [...winnerIds];

    if (participants.length <= g.numberOfWinners) {
        return reply(
            activeInteraction,
            containerDisplay({
                text: "Everyone already won, so there's nobody to reroll",
                color: 'error',
            }),
        );
    }

    if (users) {
        winnerIdsToReroll = users.filter((u) => winnerIds.includes(u));

        if (winnerIdsToReroll.length === 0) {
            return reply(
                activeInteraction,
                containerDisplay({
                    text: 'None of the user IDs you provided are winners of the giveaway. Please try again',
                    color: 'error',
                }),
            );
        }

        if (winnerIdsToReroll.length < users.length) {
            const confirmed = await showConfirmContainer(
                activeInteraction,
                'One or more of the user IDs you entered are not winners of the giveaway. Do you want to reroll the remaining ones anyway?',
                true,
            );
            if (!confirmed) return;
            activeInteraction = confirmed;
        }
    }

    if (candidateIds.length < winnerIdsToReroll.length) {
        const confirmed = await showConfirmContainer(
            activeInteraction,
            `Because there aren't enough participants, only **${candidateIds.length}** of **${winnerIdsToReroll.length}** users can be rerolled. Do you want to proceed anyway? If you do, which ones are rerolled will be chosen at random.`,
        );
        if (!confirmed) return;
        activeInteraction = confirmed;
    }

    if (
        winners.filter((w) => winnerIdsToReroll.includes(w.userId) && w.claimed)
            .length !== 0
    ) {
        const confirmed = await showConfirmContainer(
            activeInteraction,
            'One or more of the users to be rerolled have already claimed their win. Are you sure you want to reroll them?',
            true,
        );
        if (!confirmed) return;
        activeInteraction = confirmed;
    }

    let newWinnerIds: string[];
    let oldWinnerIds: string[];
    if (candidateIds.length === winnerIdsToReroll.length) {
        newWinnerIds = candidateIds;
        oldWinnerIds = winnerIdsToReroll;
    } else if (candidateIds.length < winnerIdsToReroll.length) {
        shuffleArray(winnerIdsToReroll);
        newWinnerIds = candidateIds;
        oldWinnerIds = winnerIdsToReroll.slice(0, candidateIds.length);
    } else {
        shuffleArray(candidateIds);
        newWinnerIds = candidateIds.slice(0, winnerIdsToReroll.length);
        oldWinnerIds = winnerIdsToReroll;
    }
    await activeInteraction.deferReply();

    logger.info(
        `[G] Rerolling ${newWinnerIds.length} of ${g.numberOfWinners} winner(s) of the giveaway ${g.title} (${g.uuid})...`,
    );
    const result = await rerollGiveaway({
        giveaway: g,
        newWinnerIds,
        oldWinnerIds,
        staleCheck: { participants, winners },
    });

    if (!result.success) {
        switch (result.reason) {
            case 'stale': {
                return activeInteraction.editReply(
                    containerDisplay({
                        text: 'The participants or winners changed since you started this request or the giveaway no longer exists. Please try again',
                        color: 'error',
                    }),
                );
            }
            case 'channel': {
                return activeInteraction.editReply(
                    containerDisplay({
                        text: 'The winners were rerolled, but I failed to fetch the giveaway channel. Please let a staff member know',
                        color: 'error',
                    }),
                );
            }
            case 'winners-message': {
                logger.error(
                    `[G] Giveaway ${uuid} was rerolled, but something went wrong while sending the new winners message`,
                    result.error,
                );
                return activeInteraction.editReply(
                    containerDisplay({
                        text: 'The giveaway was successfully rerolled, but something went wrong while sending the new winners message',
                        color: 'error',
                    }),
                );
            }
            case 'announcement': {
                logger.error(
                    `[G] Giveaway ${uuid} successfully rerolled, but something went wrong while updating the announcement`,
                    result.error,
                );
                return activeInteraction.editReply(
                    containerDisplay({
                        text: 'The giveaway was successfully rerolled, but something went wrong while updating the announcement message',
                        color: 'error',
                    }),
                );
            }
        }
    }

    logger.info(`[G] ${uuid} rerolled successfully`);
    return activeInteraction.editReply(
        containerDisplay({
            text: `The giveaway **${g.title}** was successfully rerolled\n-# Rerolled by <@${activeInteraction.user.id}>`,
            color: 'primary',
        }),
    );
}

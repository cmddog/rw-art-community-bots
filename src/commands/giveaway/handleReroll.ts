import {
    type ChatInputCommandInteraction,
    MessageFlags,
    PermissionFlagsBits,
    type RepliableInteraction,
} from 'discord.js';
import { db } from '../../db/client.js';
import { and, eq, inArray, isNotNull, or } from 'drizzle-orm';
import { giveawayParticipants, giveaways } from '../../db/schema.js';
import {
    containerDisplay,
    daysToMillis,
    fetchKvChannelOrNull,
    reply,
    showConfirmContainer,
    shuffleArray,
} from '../../utils.js';
import {
    giveawayContainer,
    showModConfirmButtons,
    updateWinnersMessage,
    winnersMessage,
} from '../../giveaways.utils.js';
import { scheduleGiveawayAction } from '../../giveawayActionHandler.js';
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
    const winners = participants.filter((p) => !!p.wonAt);
    const winnerIds = winners.map((w) => w.userId);
    const candidateIds = participantIds.filter((p) => !winnerIds.includes(p));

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

    logger.info(
        `[G] Rerolling ${newWinnerIds.length} of ${g.numberOfWinners} winner(s) of the giveaway ${g.title} (${g.uuid})...`,
    );
    await activeInteraction.deferReply();

    let stale = false;
    db.transaction((tx) => {
        // Re-read the state inside the transaction, so nothing can change
        // between the check and the update
        const currParticipants = tx
            .select()
            .from(giveawayParticipants)
            .where(eq(giveawayParticipants.giveawayId, uuid))
            .all();
        const currWinners = currParticipants.filter((p) => !!p.wonAt);
        stale =
            !tx
                .select({ uuid: giveaways.uuid })
                .from(giveaways)
                .where(eq(giveaways.uuid, uuid))
                .get() ||
            participants.length !== currParticipants.length ||
            winnerIds.length !== currWinners.length ||
            winnerIds.some(
                (id, i) =>
                    currWinners[i]!.userId !== id ||
                    currWinners[i]!.claimed !== winners[i]!.claimed,
            );
        if (stale) return true;

        tx.update(giveawayParticipants)
            .set({ wonAt: Date.now() })
            .where(
                and(
                    eq(giveawayParticipants.giveawayId, uuid),
                    or(
                        inArray(giveawayParticipants.userId, newWinnerIds),
                        and(
                            // Reset auto-reroll timer for unclaimed winners regardless, for simplicity
                            isNotNull(giveawayParticipants.wonAt),
                            eq(giveawayParticipants.claimed, false),
                        ),
                    ),
                ),
            )
            .run();

        tx.update(giveawayParticipants)
            .set({ wonAt: null, claimed: false })
            .where(
                and(
                    eq(giveawayParticipants.giveawayId, uuid),
                    inArray(giveawayParticipants.userId, oldWinnerIds),
                ),
            )
            .run();

        tx.update(giveaways)
            .set({ fullyCompletedTime: null, status: 'ending', rerolled: true }) // Trusts the fact that you can only reroll giveaways that didn't skip ending and already have a winnersMessageId
            .where(eq(giveaways.uuid, g.uuid))
            .run();

        return true;
    });

    if (stale) {
        return activeInteraction.editReply(
            containerDisplay({
                text: 'The participants or winners changed since you started this request or the giveaway no longer exists. Please try again',
                color: 'error',
            }),
        );
    }

    const channel = await fetchKvChannelOrNull('giveawayChannelId');
    if (!channel || !channel.isTextBased()) {
        return activeInteraction.editReply(
            containerDisplay({
                text: 'The winners were rerolled, but I failed to fetch the giveaway channel. Please let a staff member know',
                color: 'error',
            }),
        );
    }

    const updatedWinners = participantQuery.sync().filter((p) => !!p.wonAt);
    const pendingIds = updatedWinners
        .filter((w) => !w.claimed)
        .map((p) => p.userId);

    // Don't re-ping winners who weren't rerolled and had already claimed
    const message = await channel.send({
        flags: MessageFlags.IsComponentsV2,
        components: [winnersMessage({ ...g }, newWinnerIds, pendingIds, false)],
        reply: {
            messageReference: g.announcementMessageId!,
            failIfNotExists: false,
        },
    });

    db.update(giveaways)
        .set({ winnersMessageId: message.id })
        .where(eq(giveaways.uuid, g.uuid))
        .run();
    // Immediately edit all winners in after
    await updateWinnersMessage(
        uuid,
        updatedWinners.map((w) => w.userId),
        pendingIds,
    );
    scheduleGiveawayAction(uuid, Date.now() + daysToMillis(1));

    try {
        await (
            await channel.messages.fetch(g.winnersMessageId ?? '-1')
        ).delete();
    } catch {
        // Just continue without deleting if it's missing for some reason
    }

    try {
        await (
            await channel.messages.fetch(g.announcementMessageId ?? '-1')
        ).edit({
            flags: MessageFlags.IsComponentsV2,
            components: [
                giveawayContainer({
                    ...g,
                    started: true,
                    ended: true,
                    imageUrls: g.imageUrls ? JSON.parse(g.imageUrls) : null,
                    entries: participants.length,
                    endTime: g.endTime!,
                    winners: updatedWinners.map((w) => w.userId),
                }),
            ],
        });
    } catch (e) {
        logger.error(
            `[G] Giveaway ${uuid} successfully rerolled, but something went wrong while updating the announcement`,
            e,
        );
        return activeInteraction.editReply(
            containerDisplay({
                text: 'The giveaway was successfully rerolled, but something went wrong while updating the announcement message',
                color: 'error',
            }),
        );
    }

    logger.info(`[G] ${uuid} rerolled successfully`);
    return activeInteraction.editReply(
        containerDisplay({
            text: `The giveaway **${g.title}** was successfully rerolled\n-# Rerolled by <@${activeInteraction.user.id}>`,
            color: 'primary',
        }),
    );
}

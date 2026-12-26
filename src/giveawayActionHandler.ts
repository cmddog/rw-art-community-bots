import { clearTimeout } from 'node:timers';
import { logger } from './logger.js';
import {
    buildContainer,
    buildTextDisplay,
    daysToMillis,
    fetchKvChannelOrNull,
    fireAndForget,
    round,
    serverLog,
    shuffleArray,
} from './utils.js';
import { db } from './db/client.js';
import { and, eq, inArray } from 'drizzle-orm';
import { giveawayParticipants, giveaways } from './db/schema.js';
import {
    type GuildTextBasedChannel,
    type Message,
    MessageFlags,
} from 'discord.js';
import {
    giveawayContainer,
    sendGiveawayList,
    winnersMessage,
} from './giveaways.utils.js';

const timers = new Map<string, NodeJS.Timeout>();

export function cancelScheduledAction(giveawayId: string) {
    const timer = timers.get(giveawayId);

    if (timer !== undefined) {
        clearTimeout(timer);
        timers.delete(giveawayId);
        logger.info(`[G] Cancelled scheduled action for ${giveawayId}`);
    }
}

export function scheduleGiveawayAction(giveawayId: string, deadline: number) {
    cancelScheduledAction(giveawayId);

    const duration = Math.max(0, deadline - Date.now());
    const timer = setTimeout(() => {
        timers.delete(giveawayId);
        fireAndForget(processGiveaway(giveawayId));
    }, duration);

    timers.set(giveawayId, timer);
    logger.info(
        `[G] Scheduled action for ${giveawayId} to run in ${round(duration / 1000 / 60 / 60 / 24, 3)} day(s)`,
    );
}

async function processGiveaway(giveawayId: string) {
    const errorPrefix = `[G] Failed to run scheduled action for ${giveawayId}: `;
    const giveaway = db.query.giveaways
        .findFirst({ where: eq(giveaways.uuid, giveawayId) })
        .sync();
    if (!giveaway) {
        logger.warn(errorPrefix + 'No giveaway with that UUID.');
        return;
    }

    switch (giveaway.status) {
        case 'active': {
            await runGiveawayAction(giveaway, 'end', errorPrefix);
            break;
        }
        case 'ending': {
            await runGiveawayAction(giveaway, 'forceReroll', errorPrefix);
            break;
        }
        default: {
            logger.error(
                errorPrefix +
                    `Action was scheduled, but status is ${giveaway.status}. Nothing to do.`,
            );
            break;
        }
    }
}

async function runGiveawayAction(
    giveaway: typeof giveaways.$inferSelect,
    action: 'end' | 'forceReroll',
    errorPrefix: string,
) {
    const serverLogPrefix = `Attempted to run scheduled action for the giveaway "${giveaway.title}", `;

    const channel = await fetchKvChannelOrNull('giveawayChannelId');

    if (!channel || !channel.isTextBased()) {
        logger.error(
            errorPrefix +
                "Couldn't find giveaway channel or it isn't text based",
        );
        fireAndForget(
            serverLog([
                buildContainer({
                    text:
                        serverLogPrefix +
                        "but couldn't find a valid giveaway channel",
                }),
            ]),
        );
        return;
    }

    let announcementMessage: Message | null = null;
    try {
        announcementMessage = await channel.messages.fetch(
            giveaway.announcementMessageId!,
        );
    } catch (e) {
        logger.error(errorPrefix + 'Failed to fetch announcement message: ', e);
        fireAndForget(
            serverLog([
                buildContainer({
                    text:
                        serverLogPrefix +
                        'but failed to fetch the announcement message',
                    color: 'error',
                }),
            ]),
        );
        return;
    }

    const participants = db.query.giveawayParticipants
        .findMany({
            where: eq(giveawayParticipants.giveawayId, giveaway.uuid),
        })
        .sync();
    const participantIds = participants.map(({ userId }) => userId);

    const announcementBaseContent = {
        ...giveaway,
        started: true as const,
        ended: true,
        endTime: giveaway.endTime!,
        imageUrls: giveaway.imageUrls ? JSON.parse(giveaway.imageUrls) : null,
        entries: participantIds.length,
        winners: [] as string[],
    };

    // If the second one is true, the first should already be true anyway, but just in case
    if (action === 'end' || participantIds.length === 0) {
        if (Date.now() < giveaway.endTime!) {
            logger.info(
                `[G] Scheduled to end giveaway ${giveaway.title} (${giveaway.uuid}), but the end time (${new Date(giveaway.endTime!)}) has not been surpassed yet. Rescheduling...`,
            );
            scheduleGiveawayAction(giveaway.uuid, giveaway.endTime!);
            return;
        }

        logger.info(
            `[G] Ending giveaway: ${giveaway.title} (${giveaway.uuid})...`,
        );

        if (participantIds.length === 0) {
            logger.info(
                '[G] No entries, giveaway completed. Updating db and announcement without winners message...',
            );

            db.update(giveaways)
                .set({
                    status: 'completed',
                    endTime: Date.now(),
                    fullyCompletedTime: Date.now(),
                })
                .where(eq(giveaways.uuid, giveaway.uuid))
                .run();

            try {
                await announcementMessage.edit({
                    flags: MessageFlags.IsComponentsV2,
                    components: [giveawayContainer(announcementBaseContent)],
                });
            } catch (e) {
                sendEditErrorLog(e, giveaway.title, giveaway.uuid);
                return;
            }

            logger.info(`[G] Action for ${giveaway.uuid} completed`);
            fireAndForget(sendGiveawayList());
            return;
        }

        if (participantIds.length <= giveaway.numberOfWinners) {
            logger.info(
                '[G] Number of entries less or equal to number of winners, giveaway completed. Updating db, announcement, and sending winners message...',
            );

            db.transaction((tx) => {
                const now = Date.now();
                tx.update(giveaways)
                    .set({
                        status: 'completed',
                        endTime: now,
                        fullyCompletedTime: now,
                        winnersPickedTime: now,
                    })
                    .where(eq(giveaways.uuid, giveaway.uuid))
                    .run();

                tx.update(giveawayParticipants)
                    .set({
                        won: true,
                        wonPreviously: true,
                        claimed: true,
                    })
                    .where(eq(giveawayParticipants.giveawayId, giveaway.uuid))
                    .run();
            });

            announcementBaseContent.winners = participantIds;

            try {
                await announcementMessage.edit({
                    flags: MessageFlags.IsComponentsV2,
                    components: [giveawayContainer(announcementBaseContent)],
                });
            } catch (e) {
                sendEditErrorLog(e, giveaway.title, giveaway.uuid);
                return;
            }

            await channel.send({
                flags: MessageFlags.IsComponentsV2,
                components: [
                    winnersMessage({ ...giveaway }, participantIds, [], true),
                ],
                reply: {
                    messageReference: giveaway.announcementMessageId!,
                    failIfNotExists: true,
                },
            });
            fireAndForget(sendGiveawayList());
            logger.info(`[G] Action for ${giveaway.uuid} completed`);
            return;
        }

        shuffleArray(participantIds);
        const winnerIds = participantIds.slice(0, giveaway.numberOfWinners);

        logger.info(
            `[G] Pending winners picked: ${winnerIds}. Updating announcement, sending winners message, updating db...`,
        );

        announcementBaseContent.winners = winnerIds;

        try {
            await announcementMessage.edit({
                flags: MessageFlags.IsComponentsV2,
                components: [giveawayContainer(announcementBaseContent)],
            });
        } catch (e) {
            sendEditErrorLog(e, giveaway.title, giveaway.uuid);
            return;
        }

        const winnersPickedTime = Date.now();
        const wMessage = await channel.send({
            flags: MessageFlags.IsComponentsV2,
            components: [
                winnersMessage(
                    { ...giveaway, winnersPickedTime },
                    winnerIds,
                    winnerIds,
                ),
            ],
            reply: {
                messageReference: giveaway.announcementMessageId!,
                failIfNotExists: true,
            },
        });

        db.transaction((tx) => {
            tx.update(giveaways)
                .set({
                    status: 'ending',
                    endTime: winnersPickedTime,
                    winnersMessageId: wMessage.id,
                    winnersPickedTime,
                })
                .where(eq(giveaways.uuid, giveaway.uuid))
                .run();

            tx.update(giveawayParticipants)
                .set({ won: true, wonPreviously: true })
                .where(
                    and(
                        eq(giveawayParticipants.giveawayId, giveaway.uuid),
                        inArray(giveawayParticipants.userId, winnerIds),
                    ),
                )
                .run();
        });

        scheduleGiveawayAction(
            giveaway.uuid,
            winnersPickedTime + daysToMillis(1),
        );

        fireAndForget(sendGiveawayList());
    } else {
        const unclaimedWinners = participants.filter(
            (p) => p.won && !p.claimed,
        );

        if (unclaimedWinners.length === 0) {
            logger.warn(
                `[G] Scheduled to reroll giveaway ${giveaway.title} (${giveaway.uuid}), but all winners have claimed. Marking it as completed...`,
            );
            db.update(giveaways)
                .set({ status: 'completed', fullyCompletedTime: Date.now() })
                .where(eq(giveaways.uuid, giveaway.uuid))
                .run();
            return;
        }

        // If the claim deadline hasn't been surpassed yet, reschedule instead.
        // This shouldn't happen, but just in case
        if (giveaway.winnersPickedTime === null) {
            logger.warn(
                `[G] Giveaway ${giveaway.title} (${giveaway.uuid}) is 'ending' but has no winnersPickedTime. Rerolling immediately...`,
            );
        } else {
            const rerollDeadline = giveaway.winnersPickedTime + daysToMillis(1);
            if (Date.now() < rerollDeadline) {
                logger.info(
                    `[G] Scheduled to reroll giveaway ${giveaway.title} (${giveaway.uuid}), but the claim deadline (${new Date(rerollDeadline)}) has not been surpassed yet. Rescheduling...`,
                );
                scheduleGiveawayAction(giveaway.uuid, rerollDeadline);
                return;
            }
        }

        const { newWinnerIds, oldWinnerIds } = pickRerollWinners(
            participants,
            unclaimedWinners.map((w) => w.userId),
        );

        logger.info(
            `[G] Auto-rerolling ${newWinnerIds.length} of ${giveaway.numberOfWinners} winner(s) of the giveaway ${giveaway.title} (${giveaway.uuid})...`,
        );

        const result = await rerollGiveaway({
            giveaway,
            newWinnerIds,
            oldWinnerIds,
            channel,
            announcementMessage,
        });

        if (!result.success) {
            logger.error(
                `[G] Failed to auto-reroll giveaway ${giveaway.title} (${giveaway.uuid}) (${result.reason}):`,
                result.error,
            );
            fireAndForget(
                serverLog([
                    buildContainer({
                        text:
                            serverLogPrefix +
                            `auto-rerolling failed (${result.reason})`,
                        color: 'error',
                    }),
                ]),
            );
            return;
        }

        logger.info(`[G] Auto-rerolled ${giveaway.uuid} successfully`);
    }
}

export type RerollResult =
    | { success: true }
    | {
          success: false;
          reason: 'stale' | 'channel' | 'winners-message' | 'announcement';
          error?: unknown;
      };

/**
 * Picks new winners for a reroll. Participants who have never won are always
 * preferred; participants who won before are only used once every participant
 * has won at least once. If there are fewer non-winners than winners to reroll,
 * only that many winners are rerolled (chosen at random).
 */
export function pickRerollWinners(
    participants: (typeof giveawayParticipants.$inferSelect)[],
    winnerIdsToReroll: string[],
): { newWinnerIds: string[]; oldWinnerIds: string[] } {
    const nonWinners = participants.filter((p) => !p.won);
    const freshIds = nonWinners
        .filter((p) => !p.wonPreviously)
        .map((p) => p.userId);
    const repeatIds = nonWinners
        .filter((p) => p.wonPreviously)
        .map((p) => p.userId);

    shuffleArray(freshIds);
    shuffleArray(repeatIds);

    const newWinnerIds = [...freshIds, ...repeatIds].slice(
        0,
        winnerIdsToReroll.length,
    );
    let oldWinnerIds = [...winnerIdsToReroll];

    if (newWinnerIds.length < oldWinnerIds.length) {
        shuffleArray(oldWinnerIds);
        oldWinnerIds = oldWinnerIds.slice(0, newWinnerIds.length);
    }

    return { newWinnerIds, oldWinnerIds };
}

/**
 * Shared reroll logic for the /giveaway reroll command and automatic rerolls.
 * Updates the database, resends the winners message (only pinging the new
 * winners and any winners who still haven't claimed), and updates the
 * announcement. Returns a failure reason instead of replying to an
 * interaction, since there isn't one for auto rerolls.
 */
export async function rerollGiveaway({
    giveaway,
    newWinnerIds,
    oldWinnerIds,
    staleCheck,
    channel: prefetchedChannel,
    announcementMessage: prefetchedAnnouncementMessage,
}: {
    giveaway: typeof giveaways.$inferSelect;
    newWinnerIds: string[];
    oldWinnerIds: string[];
    staleCheck?: {
        participants: (typeof giveawayParticipants.$inferSelect)[];
        winners: (typeof giveawayParticipants.$inferSelect)[];
    };
    channel?: GuildTextBasedChannel;
    announcementMessage?: Message;
}): Promise<RerollResult> {
    let stale = false;
    const winnersPickedTime = Date.now();
    db.transaction((tx) => {
        if (staleCheck) {
            // Check if values are stale. Inside transaction so it's atomic
            const currParticipants = tx
                .select()
                .from(giveawayParticipants)
                .where(eq(giveawayParticipants.giveawayId, giveaway.uuid))
                .all();
            const currWinners = currParticipants.filter((p) => p.won);
            stale =
                !tx
                    .select({ uuid: giveaways.uuid })
                    .from(giveaways)
                    .where(eq(giveaways.uuid, giveaway.uuid))
                    .get() ||
                staleCheck.participants.length !== currParticipants.length ||
                staleCheck.winners.length !== currWinners.length ||
                staleCheck.winners.some(
                    (w, i) =>
                        currWinners[i]!.userId !== w.userId ||
                        currWinners[i]!.claimed !== w.claimed,
                );
            if (stale) return;
        }

        tx.update(giveawayParticipants)
            .set({ won: true, wonPreviously: true, claimed: false })
            .where(
                and(
                    eq(giveawayParticipants.giveawayId, giveaway.uuid),
                    inArray(giveawayParticipants.userId, newWinnerIds),
                ),
            )
            .run();

        tx.update(giveawayParticipants)
            .set({ won: false, claimed: false })
            .where(
                and(
                    eq(giveawayParticipants.giveawayId, giveaway.uuid),
                    inArray(giveawayParticipants.userId, oldWinnerIds),
                ),
            )
            .run();

        tx.update(giveaways)
            .set({
                fullyCompletedTime: null,
                status: 'ending',
                rerolled: true,
                winnersPickedTime,
            }) // Trusts the fact that you can only reroll giveaways that didn't skip ending and already have a winnersMessageId
            .where(eq(giveaways.uuid, giveaway.uuid))
            .run();
    });

    if (stale) return { success: false, reason: 'stale' };

    // Schedule before touching Discord, so the giveaway can't get stuck in
    // 'ending' without a timer if anything below fails
    scheduleGiveawayAction(giveaway.uuid, winnersPickedTime + daysToMillis(1));

    const channel =
        prefetchedChannel ?? (await fetchKvChannelOrNull('giveawayChannelId'));
    if (!channel || !channel.isTextBased())
        return { success: false, reason: 'channel' };

    const updatedParticipants = db.query.giveawayParticipants
        .findMany({
            where: eq(giveawayParticipants.giveawayId, giveaway.uuid),
        })
        .sync();
    const updatedWinners = updatedParticipants.filter((p) => p.won);
    const pendingIds = updatedWinners
        .filter((w) => !w.claimed)
        .map((w) => w.userId);

    let message: Message;
    try {
        // Don't re-ping winners who weren't rerolled and had already claimed
        message = await channel.send({
            flags: MessageFlags.IsComponentsV2,
            components: [
                winnersMessage(
                    { ...giveaway, winnersPickedTime },
                    updatedWinners.map((w) => w.userId),
                    pendingIds,
                ),
                buildTextDisplay('*This giveaway was rerolled*'),
            ],
            reply: {
                messageReference: giveaway.announcementMessageId!,
                failIfNotExists: false,
            },
            allowedMentions: {
                parse: [],
                users: pendingIds,
            },
        });
    } catch (error) {
        return { success: false, reason: 'winners-message', error };
    }

    db.update(giveaways)
        .set({ winnersMessageId: message.id })
        .where(eq(giveaways.uuid, giveaway.uuid))
        .run();

    try {
        await (
            await channel.messages.fetch(giveaway.winnersMessageId ?? '-1')
        ).delete();
    } catch {
        // Just continue without deleting if it's missing for some reason
    }

    try {
        const announcementMessage =
            prefetchedAnnouncementMessage ??
            (await channel.messages.fetch(giveaway.announcementMessageId!));
        await announcementMessage.edit({
            flags: MessageFlags.IsComponentsV2,
            components: [
                giveawayContainer({
                    ...giveaway,
                    started: true,
                    ended: true,
                    imageUrls: giveaway.imageUrls
                        ? JSON.parse(giveaway.imageUrls)
                        : null,
                    entries: updatedParticipants.length,
                    endTime: giveaway.endTime!,
                    winners: updatedWinners.map((w) => w.userId),
                }),
            ],
        });
    } catch (error) {
        return { success: false, reason: 'announcement', error };
    }

    fireAndForget(sendGiveawayList());
    return { success: true };
}

function sendEditErrorLog(e: unknown, name: string, uuid: string) {
    logger.error(
        `Something went wrong trying to edit the announcement for ${name} (${uuid})`,
        e,
    );
    fireAndForget(
        serverLog([
            buildContainer({
                text: `Something went wrong trying to edit the announcement for the giveaway **${name}**. Was it deleted? Either way, stuff's broken`,
                color: 'error',
            }),
        ]),
    );
}

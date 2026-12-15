import { clearTimeout } from 'node:timers';
import { logger } from './logger.js';
import {
    buildContainer,
    daysToMillis,
    fireAndForget,
    round,
    serverLog,
    shuffleArray,
} from './utils.js';
import { db } from './db/client.js';
import { and, eq, inArray } from 'drizzle-orm';
import { giveawayParticipants, giveaways, keyValue } from './db/schema.js';
import { guild } from './discordClient.js';
import { type Message, MessageFlags } from 'discord.js';
import { giveawayContainer, winnersMessage } from './giveaways.utils.js';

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

    const kv = db.query.keyValue
        .findFirst({ where: eq(keyValue.key, 'giveawayChannelId') })
        .sync();

    if (!kv) {
        logger.error(errorPrefix + 'There is no giveaway channel set');
        fireAndForget(
            serverLog([
                buildContainer({
                    text: serverLogPrefix + 'but no giveaway channel is set.',
                    color: 'error',
                }),
            ]),
        );
        return;
    }

    const channel = await guild.channels.fetch(kv.value);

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

    const participantIds = db.query.giveawayParticipants
        .findMany({
            where: eq(giveawayParticipants.giveawayId, giveaway.uuid),
        })
        .sync()
        .map(({ userId }) => userId);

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
            return;
        }

        if (participantIds.length <= giveaway.numberOfWinners) {
            logger.info(
                '[G] Number of entries less or equal to number of winners, giveaway completed. Updating db, announcement, and sending winners message...',
            );

            db.transaction((tx) => {
                tx.update(giveaways)
                    .set({
                        status: 'completed',
                        endTime: Date.now(),
                        fullyCompletedTime: Date.now(),
                    })
                    .where(eq(giveaways.uuid, giveaway.uuid))
                    .run();

                tx.update(giveawayParticipants)
                    .set({
                        wonAt: Date.now(),
                        claimed: true,
                    })
                    .where(eq(giveawayParticipants.giveawayId, giveaway.uuid))
                    .run();
                return true;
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

        const wMessage = await channel.send({
            flags: MessageFlags.IsComponentsV2,
            components: [winnersMessage({ ...giveaway }, winnerIds, winnerIds)],
            reply: {
                messageReference: giveaway.announcementMessageId!,
                failIfNotExists: true,
            },
        });

        db.transaction((tx) => {
            tx.update(giveaways)
                .set({
                    status: 'ending',
                    endTime: Date.now(),
                    winnersMessageId: wMessage.id,
                })
                .where(eq(giveaways.uuid, giveaway.uuid))
                .run();

            tx.update(giveawayParticipants)
                .set({ wonAt: Date.now() })
                .where(
                    and(
                        eq(giveawayParticipants.giveawayId, giveaway.uuid),
                        inArray(giveawayParticipants.userId, winnerIds),
                    ),
                )
                .run();
            return true;
        });

        scheduleGiveawayAction(giveaway.uuid, Date.now() + daysToMillis(1));
    } else {
        // TODO: Implement once /giveaway reroll is implemented, since this can share the function
    }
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

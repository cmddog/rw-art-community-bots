import { clearTimeout } from 'node:timers';
import { logger } from './logger.js';
import { round } from './utils.js';

const timers = new Map<string, NodeJS.Timeout>();

export function cancelScheduledAction(giveawayId: string) {
    const timer = timers.get(giveawayId);

    if (timer !== undefined) {
        clearTimeout(timer);
        timers.delete(giveawayId);
        logger.info(`[Giveaways] Cancelled scheduled action for ${giveawayId}`);
    }
}

export function scheduleGiveawayAction(giveawayId: string, deadline: number) {
    cancelScheduledAction(giveawayId);

    const duration = Math.max(0, deadline - Date.now());
    const timer = setTimeout(() => {
        timers.delete(giveawayId);
        processGiveaway(giveawayId);
    }, duration);

    timers.set(giveawayId, timer);
    logger.info(
        `[Giveaways] Scheduled action for ${giveawayId} to run in ${round(duration / 1000 / 60 / 60 / 24, 3)} day(s)`,
    );
}

function processGiveaway(giveawayId: string) {}

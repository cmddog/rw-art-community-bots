import { type Client, Events } from 'discord.js';
import { logger } from '../logger.js';

export const name = Events.ClientReady;
export const once = true;

export function execute(client: Client<true>) {
    logger.info(
        `Ready! Started in ${process.uptime().toFixed(2)}s. Logged in as ${client.user.tag}.`,
    );
}

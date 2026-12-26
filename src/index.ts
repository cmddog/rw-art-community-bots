import { Client, Collection, GatewayIntentBits } from 'discord.js';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { daysToMillis, isCommand } from './utils.js';
import * as path from 'node:path';
import * as fs from 'node:fs';
import { db } from './db/client.js';
import { eq } from 'drizzle-orm';
import { giveaways, keyValue } from './db/schema.js';
import { logger } from './logger.js';
import { setGuild } from './discordClient.js';
import { scheduleGiveawayAction } from './giveawayActionHandler.js';
import { setInterval } from 'node:timers';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const instanceName = process.env.BOT_INSTANCE;
const instanceConfig = instanceName
    ? JSON.parse(
          fs.readFileSync(
              path.join(__dirname, `../instances/${instanceName}.json`),
              'utf-8',
          ),
      )
    : null;

const intentMap: Record<string, GatewayIntentBits> = {
    Guilds: GatewayIntentBits.Guilds,
    GuildMembers: GatewayIntentBits.GuildMembers,
};

const intentNames: string[] = instanceConfig?.intents ?? [
    'Guilds',
    'GuildMembers',
];
const unknownIntents = intentNames.filter(
    (name) => !Object.hasOwn(intentMap, name),
);

if (unknownIntents.length > 0) {
    logger.warn(
        `Ignoring unknown intent${unknownIntents.length > 1 ? 's' : ''} in ${instanceName ? `instance ${instanceName}` : 'the default config'}: ${unknownIntents.join(', ')}. Valid intents: ${Object.keys(intentMap).join(', ')}`,
    );
}

const intents = intentNames
    .filter((name) => Object.hasOwn(intentMap, name))
    .map((name) => intentMap[name]!);

logger.info(
    `Starting ${instanceName ? `bot instance ${instanceName}` : 'default bot instance'} with these intents: ${intentNames.join(', ')}`,
);

const client = new Client({ intents });

client.commands = new Collection();
const foldersPath = path.join(__dirname, 'commands');
const commandFolders = fs.readdirSync(foldersPath);

logger.info('Loading commands...');
for (const folder of commandFolders) {
    const commandsPath = path.join(foldersPath, folder);
    const commandFiles = fs
        .readdirSync(commandsPath)
        .filter((file) => file.endsWith('.ts'));
    for (const file of commandFiles) {
        const filePath = path.join(commandsPath, file);
        if (/[\/\\]handle/.test(filePath)) continue;
        const command = await import(pathToFileURL(filePath).href);
        if (isCommand(command)) {
            if (
                !instanceConfig ||
                instanceConfig.commands.includes('*') ||
                instanceConfig.commands.includes(command.data.name)
            ) {
                logger.info(
                    `Pushing command at '${filePath
                        .split(/[\/\\]/)
                        .slice(-2)
                        .join('/')}'`,
                );
                client.commands.set(command.data.name, command);
            }
        } else {
            logger.warn(
                `The command at ${filePath} is missing a required "data" or "execute" property.`,
            );
        }
    }
}
logger.info('Loaded commands');

const eventsPath = path.join(__dirname, 'events');
const eventFiles = fs
    .readdirSync(eventsPath)
    .filter((file) => file.endsWith('.ts'));

logger.info('Loading event handlers...');
for (const file of eventFiles) {
    const filePath = path.join(eventsPath, file);
    const event = await import(pathToFileURL(filePath).href);

    if (event.requiredIntents && instanceConfig) {
        const satisfied = event.requiredIntents.every((intent: string) =>
            instanceConfig.intents?.includes(intent),
        );
        if (!satisfied) continue;
    }

    const listener = (...args: unknown[]) => {
        Promise.resolve(event.execute(...args)).catch((error) => {
            logger.error(`Unhandled error in event ${event.name}:`, error);
        });
    };
    if (event.once) {
        client.once(event.name, listener);
    } else {
        client.on(event.name, listener);
    }
    logger.info(`Loaded event ${event.name}`);
}
logger.info('Loaded event handlers');

logger.info('Logging into client');
await client.login(process.env.DISCORD_TOKEN);

logger.info('Fetching guild...');
setGuild(await client.guilds.fetch(process.env.GUILD_ID ?? '0')); // gotta change this if the bot is ever supposed to do more than one server for some reason
logger.info('Guild fetched');

const statusKv = db.query.keyValue
    .findFirst({
        where: eq(keyValue.key, 'status'),
    })
    .sync();
if (statusKv)
    client.user?.setPresence({
        activities: [
            {
                name: statusKv.value,
            },
        ],
        status: 'online',
    });

logger.info('Rescheduling giveaway actions...');
let gScheduled = 0;
let gCount: number;
const gs = db.query.giveaways.findMany().sync();
gCount = gs.length;
gs.forEach((g) => {
    switch (g.status) {
        case 'active':
            scheduleGiveawayAction(g.uuid, g.endTime!);
            gScheduled++;
            break;
        case 'ending':
            scheduleGiveawayAction(
                g.uuid,
                g.winnersPickedTime! + daysToMillis(1),
            );
            gScheduled++;
    }
});
logger.info(`Scheduled actions for ${gScheduled} of ${gCount} giveaways`);

logger.info('Scheduling giveaway pruning interval...');
const pruneGiveaways = () => {
    const gs = db.query.giveaways.findMany().sync();
    let pruned = 0;
    gs.forEach((g) => {
        switch (g.status) {
            case 'pending':
                if (g.creationTime + daysToMillis(14) < Date.now()) {
                    db.delete(giveaways)
                        .where(eq(giveaways.uuid, g.uuid))
                        .run();
                    pruned++;
                }
                break;
            case 'completed':
                if (g.fullyCompletedTime! + daysToMillis(14) < Date.now()) {
                    db.delete(giveaways)
                        .where(eq(giveaways.uuid, g.uuid))
                        .run();
                    pruned++;
                }
                break;
        }
    });
    if (pruned > 0) logger.info(`Pruned ${pruned} giveaways`);
};
pruneGiveaways();
setInterval(pruneGiveaways, 1000 * 60 * 60);
logger.info('index.ts done!');

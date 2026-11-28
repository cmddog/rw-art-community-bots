import { REST, Routes } from 'discord.js';
import type { RESTPutAPIApplicationGuildCommandsResult } from 'discord-api-types/v10';
import { isCommand } from './src/utils.js';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';
import * as fs from 'node:fs';
import { logger } from './src/logger.js';

const token = process.env.DISCORD_TOKEN;
const clientId = process.env.APP_ID;
const guildId = process.env.GUILD_ID;

if (!token || !clientId || !guildId) {
    console.error('Required environment variables not defined.');
    process.exit(1);
}

logger.info(`Deploying commands for ${clientId}`);

const commands = [];
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const foldersPath = path.join(__dirname, 'src/commands');
const commandFolders = fs.readdirSync(foldersPath);

const instanceName = process.env.BOT_INSTANCE;
const instanceConfig = instanceName
    ? JSON.parse(
          fs.readFileSync(
              path.join(__dirname, `./instances/${instanceName}.json`),
              'utf-8',
          ),
      )
    : null;

logger.info(
    instanceName
        ? `Loaded instance ${instanceName}`
        : `No instance file found, loading all commands`,
);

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
                commands.push(command.data.toJSON());
            }
        } else {
            logger.warn(
                `The command at ${filePath} is missing a required "data" or "execute" property.`,
            );
        }
    }
}

const rest = new REST().setToken(token);

(async () => {
    try {
        logger.info(
            `Started refreshing ${commands.length} application (/) commands.`,
        );

        const data = (await rest.put(
            Routes.applicationGuildCommands(clientId, guildId),
            { body: commands },
        )) as RESTPutAPIApplicationGuildCommandsResult;

        logger.info(
            `Successfully reloaded ${data.length} application (/) commands for ${clientId}.`,
        );
    } catch (error) {
        logger.error(
            `There was an error while refreshing application commands: `,
            error,
        );
        process.exitCode = 1;
    }
})();

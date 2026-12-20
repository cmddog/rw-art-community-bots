import type {
    AccentColor,
    Command,
    ContainerOptions,
    PartialMessageOptions,
} from './types.js';
import { db } from './db/client.js';
import { keyValue, pseudonyms } from './db/schema.js';
import {
    ActionRowBuilder,
    ButtonBuilder,
    type ButtonInteraction,
    ButtonStyle,
    type ChatInputCommandInteraction,
    ComponentType,
    ContainerBuilder,
    type GuildBasedChannel,
    type GuildTextBasedChannel,
    type InteractionReplyOptions,
    MessageFlags,
    PermissionFlagsBits,
    type RepliableInteraction,
    type TextChannel,
    TextDisplayBuilder,
} from 'discord.js';
import { eq } from 'drizzle-orm';
import {
    adjectives,
    animals,
    colors,
    uniqueNamesGenerator,
} from 'unique-names-generator';
import { logger } from './logger.js';
import { randomUUIDv7 } from 'node:crypto';
import { guild } from './discordClient.js';

export function isCommand(value: unknown): value is Command {
    return (
        typeof value === 'object' &&
        value !== null &&
        'data' in value &&
        'execute' in value
    );
}

export function isAutocompleteCommand(
    cmd: Command,
): cmd is Command & Required<Pick<Command, 'autocomplete'>> {
    return typeof cmd.autocomplete === 'function';
}

export async function getOrCreatePseudonym(userId: string) {
    const existing = db.query.pseudonyms
        .findFirst({
            where: eq(pseudonyms.userId, userId),
        })
        .sync();

    if (existing) return existing.pseudonym;

    const all = db.select().from(pseudonyms).all();
    let pseudonym: string;
    do {
        pseudonym = uniqueNamesGenerator({
            dictionaries: [colors, adjectives, animals],
            separator: '-',
            style: 'lowerCase',
        });
    } while (all.some((row) => row.pseudonym === pseudonym));

    db.insert(pseudonyms).values({ userId, pseudonym }).run();
    logger.info(`New pseudonym "${pseudonym}" created for ${userId}`);
    return pseudonym;
}

export const ACCENT_COLORS: Record<AccentColor, number> = {
    error: 0xea5d5c,
    primary: 0x5865f2,
};

export function buildContainer({
    text,
    color,
}: ContainerOptions = {}): ContainerBuilder {
    const container = new ContainerBuilder();

    if (text) {
        container.addTextDisplayComponents(
            new TextDisplayBuilder().setContent(text),
        );
    }

    if (color) {
        container.setAccentColor(ACCENT_COLORS[color]);
    }

    return container;
}

export function buildTextDisplay(content: string) {
    return new TextDisplayBuilder().setContent(content);
}

export function toReplyOptions(
    components: (ContainerBuilder | ActionRowBuilder<ButtonBuilder>)[],
    flags?: MessageFlags,
): PartialMessageOptions {
    return {
        components,
        flags: MessageFlags.IsComponentsV2 | (flags ?? 0),
    };
}

export function containerDisplay(
    options?: ContainerOptions,
    flags?: MessageFlags,
): PartialMessageOptions {
    return toReplyOptions([buildContainer(options)], flags);
}

export async function serverLog(
    components: (ContainerBuilder | ActionRowBuilder<ButtonBuilder>)[],
) {
    const channel = await fetchKvChannelOrNull('loggingChannelId');
    if (!channel || !channel.isTextBased()) return false;

    await channel.send({
        components,
        flags: MessageFlags.IsComponentsV2,
        allowedMentions: { parse: [] },
    });
    return true;
}

export function fireAndForget(promise: Promise<unknown>) {
    promise.catch(logger.error);
}

export async function verifyChannelSendPermission(
    interaction: ChatInputCommandInteraction,
    channel: GuildTextBasedChannel | TextChannel,
) {
    if (
        !channel
            .permissionsFor(interaction.client.user)
            ?.has(PermissionFlagsBits.SendMessages)
    ) {
        await interaction.reply(
            containerDisplay(
                {
                    text: `I don't have permission to send messages in ${channel}`,
                    color: 'error',
                },
                MessageFlags.Ephemeral,
            ),
        );
        return false;
    }
    return true;
}

/**
 * Shorthand for ephemerally replying to an interaction
 */
export function reply(
    interaction: RepliableInteraction,
    options: InteractionReplyOptions,
) {
    return interaction.reply({
        ...options,
        flags:
            (typeof options.flags === 'number' ? options.flags : 0) |
            MessageFlags.Ephemeral,
    });
}

/**
 * Shorthand for interaction.deferReply({ flags: MessageFlags.Ephemeral })
 */
export function deferReply(interaction: RepliableInteraction) {
    return interaction.deferReply({
        flags: MessageFlags.Ephemeral,
    });
}

export function daysToMillis(days: number) {
    return 1000 * /*60 * 60 **/ 24 * days; // TODO for testing purposes, uncomment when done
}

/**
 * Returned interaction must be responded to within 3 seconds
 */
export async function showConfirmContainer(
    interaction: RepliableInteraction,
    content: string,
    ephemeral: boolean = true,
): Promise<ButtonInteraction | undefined> {
    const uuid = randomUUIDv7();
    const messageContent = (
        confirmed: boolean = false,
    ): PartialMessageOptions => {
        return {
            components: [
                new ContainerBuilder()
                    .addTextDisplayComponents(buildTextDisplay(content))
                    .addActionRowComponents(
                        new ActionRowBuilder<ButtonBuilder>().setComponents(
                            new ButtonBuilder()
                                .setLabel('Cancel')
                                .setCustomId(`dialog:${uuid}:cancel`)
                                .setStyle(ButtonStyle.Secondary)
                                .setDisabled(confirmed),
                            new ButtonBuilder()
                                .setLabel(confirmed ? 'Confirmed' : 'Confirm')
                                .setCustomId(`dialog:${uuid}:confirm`)
                                .setStyle(ButtonStyle.Danger)
                                .setDisabled(confirmed),
                        ),
                    ),
            ],
            flags:
                MessageFlags.IsComponentsV2 |
                (ephemeral ? MessageFlags.Ephemeral : 0),
        };
    };

    const response = await interaction.reply(messageContent());
    const message = await response.fetch();

    try {
        const i = await message.awaitMessageComponent({
            time: 60_000,
            componentType: ComponentType.Button,
            filter: (i) =>
                i.user.id === interaction.user.id &&
                i.customId.startsWith(`dialog:${uuid}:`),
        });

        const [_, __, action] = i.customId.split(':');

        if (action === 'confirm') {
            await interaction.editReply(messageContent(true));
            return i;
        }

        await i.update(containerDisplay({ text: 'Cancelled' }));
        return undefined;
    } catch {
        fireAndForget(
            interaction.editReply(
                containerDisplay({ text: 'Interaction timed out' }),
            ),
        );
        return undefined;
    }
}

export const round = (n: number, dp: number) => {
    const h = +'1'.padEnd(dp + 1, '0');
    return Math.round(n * h) / h;
};

// Source: https://www.geeksforgeeks.org/dsa/shuffle-a-given-array-using-fisher-yates-shuffle-algorithm/
export function shuffleArray(arr: any[]) {
    for (let i = arr.length - 1; i > 0; i--) {
        let j = Math.floor(Math.random() * (i + 1));
        [arr[i], arr[j]] = [arr[j], arr[i]];
    }
}

export async function fetchKvChannelOrNull(
    key: string,
): Promise<GuildBasedChannel | null> {
    try {
        return await guild.channels.fetch(
            (
                db.query.keyValue
                    .findFirst({ where: eq(keyValue.key, key) })
                    .sync() ?? { value: '-1' }
            ).value,
        );
    } catch {
        return null;
    }
}

import type { GiveawayInput, GiveawayMessageData } from './types.js';
import {
    ActionRowBuilder,
    ButtonBuilder,
    type ButtonInteraction,
    ButtonStyle,
    ContainerBuilder,
    LabelBuilder,
    MediaGalleryBuilder,
    type MediaGalleryItemBuilder,
    type Message,
    MessageFlags,
    ModalBuilder,
    type ModalSubmitInteraction,
    type RepliableInteraction,
    type Role,
    SectionBuilder,
    SeparatorBuilder,
    StringSelectMenuBuilder,
    StringSelectMenuOptionBuilder,
    TextInputBuilder,
    TextInputStyle,
} from 'discord.js';
import {
    ACCENT_COLORS,
    buildContainer,
    buildTextDisplay,
    containerDisplay,
    daysToMillis,
    fetchKvChannelOrNull,
    fireAndForget,
    serverLog,
    showConfirmContainer,
} from './utils.js';
import { db } from './db/client.js';
import {
    giveawayParticipants,
    giveawayPingRoles,
    giveaways,
    keyValue,
} from './db/schema.js';
import { count, eq } from 'drizzle-orm';
import { logger } from './logger.js';
import { guild } from './discordClient.js';

export const MAX_PING_ROLES = 25;

export function getRoleOptionLabel(role: { id: string; name: string }): string {
    const name = role.name.replace(/\p{C}/gu, '').trim();
    return name.slice(0, 100) || role.id;
}

export async function getPingRoles(): Promise<Role[]> {
    const roleIds = db.query.giveawayPingRoles
        .findMany()
        .sync()
        .map((i) => i.roleId);

    const roles = await Promise.all(
        roleIds.map(async (id) => {
            try {
                const role = await guild.roles.fetch(id);
                if (!role)
                    db.delete(giveawayPingRoles)
                        .where(eq(giveawayPingRoles.roleId, id))
                        .run();
                return role;
            } catch (error) {
                logger.error(
                    `[G] Failed to fetch giveaway ping role ${id}:`,
                    error,
                );
                return null;
            }
        }),
    );

    return roles.filter((role): role is Role => role !== null);
}

export function giveawayContainer(data: GiveawayMessageData): ContainerBuilder {
    const container = new ContainerBuilder();

    if (data.ended) container.setAccentColor(ACCENT_COLORS.error);
    else container.setAccentColor(0xf0b433);

    const title =
        data.pingRoleId && !data.ended
            ? `## <@&${data.pingRoleId}> ✦ ${data.title}`
            : `## Giveaway${data.ended ? ' Ended' : ''} ✦ ${data.title}`;
    if (data.started)
        container.addTextDisplayComponents(buildTextDisplay(title));
    else
        container.addSectionComponents(
            new SectionBuilder()
                .addTextDisplayComponents(buildTextDisplay(title))
                .setButtonAccessory(
                    new ButtonBuilder()
                        .setCustomId(`giveaway:${data.uuid}:start`)
                        .setLabel('Start')
                        .setStyle(ButtonStyle.Primary)
                        .setEmoji({ name: '📢' }),
                ),
        );

    if (data.description)
        container.addTextDisplayComponents(buildTextDisplay(data.description));

    if (!data.started && data.spoilImages)
        container.addTextDisplayComponents(
            buildTextDisplay(
                '*Any **images** added to this giveaway will currently be **spoiled***',
            ),
        );
    else if (data.imageUrls && data.imageUrls.length > 0)
        container.addMediaGalleryComponents(
            new MediaGalleryBuilder().addItems(
                data.imageUrls.map(
                    (url) => (item: MediaGalleryItemBuilder) =>
                        item.setURL(url).setSpoiler(data.spoilImages),
                ),
            ),
        );

    container.addTextDisplayComponents(
        buildTextDisplay(
            `**Host**: <@${data.creatorId}> ⸺ Up to **${data.numberOfWinners}** winner${data.numberOfWinners > 1 ? 's' : ''} ⸺ ${data.ended ? `Ended <t:${Math.floor(data.endTime / 1000)}:R>` : data.started ? `Ends <t:${Math.floor(data.endTime / 1000)}:R>` : `**Duration**: ${data.duration} day${data.duration > 1 ? 's' : ''}`}`,
        ),
    );

    if (data.started)
        container.addActionRowComponents(
            new ActionRowBuilder<ButtonBuilder>().setComponents(
                ...(data.ended
                    ? []
                    : [
                          new ButtonBuilder()
                              .setCustomId(`giveaway:${data.uuid}:enter`)
                              .setEmoji({ name: '🎁' })
                              .setStyle(ButtonStyle.Primary)
                              .setLabel('Enter'),
                      ]),
                new ButtonBuilder()
                    .setCustomId(`giveaway:${data.uuid}:entries`)
                    .setStyle(ButtonStyle.Secondary)
                    .setLabel(`Entries: ${data.entries}`)
                    .setDisabled(data.entries === 0),
            ),
        );

    if (data.ended)
        container
            .addSeparatorComponents(new SeparatorBuilder())
            .addTextDisplayComponents(
                buildTextDisplay(
                    data.winners.length === 0
                        ? data.entries === 0
                            ? 'There were no entries, so no winners have been picked'
                            : 'No winners have been picked'
                        : `**Winner${data.numberOfWinners > 1 ? 's' : ''}: ${data.winners.map((id) => `<@${id}>`).join(' ')}**`,
                ),
            );

    container.addTextDisplayComponents(
        buildTextDisplay(`-# *UUID: ${data.uuid}*`),
    );

    return container;
}

export function winnersMessage(
    data: Pick<
        typeof giveaways.$inferSelect,
        | 'title'
        | 'uuid'
        | 'creatorId'
        | 'postCompletionMessage'
        | 'winnersPickedTime'
    >,
    winnerIds: string[],
    pendingIds: string[],
    fewerOrEqualEntries: boolean = false,
): ContainerBuilder {
    const completed = fewerOrEqualEntries || pendingIds.length === 0;
    const claimDeadline = data.winnersPickedTime
        ? `<t:${Math.floor((data.winnersPickedTime + daysToMillis(1)) / 1000)}:R>`
        : null;
    const container = buildContainer({ color: 'primary' }).addSectionComponents(
        new SectionBuilder()
            .addTextDisplayComponents(
                buildTextDisplay(
                    `The giveaway **${data.title}** has concluded and the winner${winnerIds.length === 1 ? ' is' : 's are'}:${winnerIds.length > 1 ? '\n' : ' '}` +
                        winnerIds.map((id) => `<@${id}>`).join(' ') +
                        (fewerOrEqualEntries
                            ? '\nThere were fewer entries than possible winners, so everyone wins!'
                            : completed
                              ? ''
                              : winnerIds.length === 1
                                ? `\n-# They must claim ${claimDeadline ?? 'in 24h'} or be rerolled automatically`
                                : `\n-# Pending (auto rerolling ${claimDeadline ?? 'in 24h'}):\n-# ${pendingIds.map((id) => `<@${id}>`).join(' ')}`),
                ),
            )
            .setButtonAccessory(
                new ButtonBuilder()
                    .setCustomId(`giveaway:${data.uuid}:claim`)
                    .setLabel(completed ? 'Claimed' : 'Claim')
                    .setEmoji({ name: completed ? '🎊' : '🎉' })
                    .setStyle(ButtonStyle.Primary)
                    .setDisabled(completed),
            ),
    );
    if (data.postCompletionMessage) {
        container
            .addSeparatorComponents(new SeparatorBuilder())
            .addTextDisplayComponents(
                buildTextDisplay(
                    `**Message from <@${data.creatorId}>:**\n${data.postCompletionMessage}`,
                ),
            );
    }
    return container;
}

export async function updateWinnersMessage(
    uuid: string,
    winnerIds: string[],
    pending: string[],
) {
    const g = db.query.giveaways
        .findFirst({ where: eq(giveaways.uuid, uuid) })
        .sync();
    const channel = await fetchKvChannelOrNull('giveawayChannelId');
    if (!g || !g.winnersMessageId || !channel || !channel.isTextBased())
        return false;
    const message = await channel.messages
        .fetch(g.winnersMessageId)
        .catch(() => null);
    if (!message) return false;
    try {
        await message.edit({
            flags: MessageFlags.IsComponentsV2,
            components: [
                winnersMessage({ ...g }, winnerIds, pending),
                ...(g.rerolled
                    ? [buildTextDisplay('*This giveaway was rerolled*')]
                    : []),
            ],
            allowedMentions: {
                users: pending,
            },
        });
        return true;
    } catch (e) {
        logger.error(
            `Something went wrong trying to edit the winners message of ${uuid}`,
            e,
        );
        fireAndForget(
            serverLog([
                buildContainer({
                    text: `Something went wrong trying to edit the message of **${uuid}**. Was it deleted? Either way, stuff's broken`,
                    color: 'error',
                }),
            ]),
        );
        return false;
    }
}

export async function handleGiveawayModal(
    interaction: Exclude<RepliableInteraction, ModalSubmitInteraction>,
    input: GiveawayInput,
    uuid: string,
    allOptional: boolean = false,
) {
    const modalId = `giveaway-modal:${uuid}:${interaction.id}`;
    const roles = await getPingRoles();

    const modal = new ModalBuilder()
        .setCustomId(modalId)
        .setTitle('Create Giveaway')
        .addLabelComponents(
            new LabelBuilder()
                .setLabel('Title')
                .setDescription(
                    'Displayed in the header of the message, up to 40 characters',
                )
                .setTextInputComponent(
                    new TextInputBuilder()
                        .setCustomId('title')
                        .setMinLength(1)
                        .setMaxLength(40)
                        .setStyle(TextInputStyle.Short)
                        .setPlaceholder('Free Nitro')
                        .setRequired(!allOptional),
                ),
        )
        .addLabelComponents(
            new LabelBuilder()
                .setLabel('Duration')
                .setDescription(
                    'How long people will be able to enter the giveaway before it concludes',
                )
                .setStringSelectMenuComponent(
                    new StringSelectMenuBuilder()
                        .setCustomId('duration')
                        .setPlaceholder('1-3 days')
                        .setOptions(
                            ...[...Array(7).keys()].map((i) =>
                                new StringSelectMenuOptionBuilder()
                                    .setLabel(`${i + 1} day${i > 0 ? 's' : ''}`)
                                    .setValue(`${i + 1}`),
                            ),
                        )
                        .setRequired(!allOptional),
                ),
        )
        .addLabelComponents(
            new LabelBuilder()
                .setLabel('Max number of winners')
                .setDescription(
                    'Must be a number between 1 and 99. Defines the amount of users that can win this giveaway',
                )
                .setTextInputComponent(
                    new TextInputBuilder()
                        .setCustomId('numberOfWinners')
                        .setStyle(TextInputStyle.Short)
                        .setPlaceholder('1')
                        .setMinLength(1)
                        .setMaxLength(2)
                        .setRequired(!allOptional),
                ),
        )
        .addLabelComponents(
            new LabelBuilder()
                .setLabel('Description')
                .setDescription(
                    'Optional description to list more info, up to 1000 characters. Allows markdown formatting',
                )
                .setTextInputComponent(
                    new TextInputBuilder()
                        .setCustomId('description')
                        .setMinLength(3)
                        .setMaxLength(1000)
                        .setStyle(TextInputStyle.Paragraph)
                        .setPlaceholder(
                            'Every winner will receive 100 years of free nitro no strings attached',
                        )
                        .setRequired(false),
                ),
        );

    if (roles.length > 0)
        modal.addLabelComponents(
            new LabelBuilder()
                .setLabel('Ping Role')
                .setDescription(
                    'The role that will be pinged when this giveaway starts',
                )
                .setStringSelectMenuComponent(
                    new StringSelectMenuBuilder()
                        .setCustomId('pingRole')
                        .setPlaceholder('Choose a ping role')
                        .setOptions(
                            roles
                                .slice(0, MAX_PING_ROLES)
                                .map((role) =>
                                    new StringSelectMenuOptionBuilder()
                                        .setLabel(getRoleOptionLabel(role))
                                        .setValue(role.id),
                                ),
                        )
                        .setRequired(false),
                ),
        );

    await interaction.showModal(modal);
    try {
        const modalInteraction = await interaction.awaitModalSubmit({
            time: 300_000,
            filter: (i) =>
                i.customId === modalId && i.user.id === interaction.user.id,
        });

        const numberOfWinners =
            +modalInteraction.fields.getTextInputValue('numberOfWinners');
        let selectedPingRole: string | null = null;
        if (roles.length > 0) {
            selectedPingRole =
                modalInteraction.fields.getStringSelectValues('pingRole')[0] ??
                null;
        }

        Object.assign(input, {
            title:
                modalInteraction.fields.getTextInputValue('title').trim() ||
                null,
            duration:
                +modalInteraction.fields.getStringSelectValues(
                    'duration',
                )[0]! || null,
            numberOfWinners,
            description:
                modalInteraction.fields
                    .getTextInputValue('description')
                    .trim() || null,
            pingRoleId: selectedPingRole ?? null,
        });

        const invalid = isNaN(numberOfWinners) || numberOfWinners < 1;
        if (invalid) {
            if (allOptional) input.numberOfWinners = null;
            else
                return modalInteraction.reply(
                    containerDisplay(
                        {
                            text: 'Number of winners must be a number between 1 and 99',
                            color: 'error',
                        },
                        MessageFlags.Ephemeral,
                    ),
                );
        }

        return modalInteraction;
    } catch {
        return;
    }
}

export async function showModConfirmButtons(
    interaction: RepliableInteraction,
    action: string,
): Promise<ButtonInteraction | undefined> {
    return showConfirmContainer(
        interaction,
        `### This giveaway belongs to someone else, are you sure you want to ${action} it?`,
        false,
    );
}

export function getEntries(uuid: string) {
    return (
        db
            .select({ entries: count() })
            .from(giveawayParticipants)
            .where(eq(giveawayParticipants.giveawayId, uuid))
            .get()!.entries ?? 0
    );
}

export function getRunningGiveaways(): string[] {
    const running = db
        .select({
            title: giveaways.title,
            creatorId: giveaways.creatorId,
            pingRoleId: giveaways.pingRoleId,
            alias: giveawayPingRoles.alias,
            announcementUrl: giveaways.announcementMessageUrl,
            endTime: giveaways.endTime,
        })
        .from(giveaways)
        .where(eq(giveaways.status, 'active'))
        .orderBy(giveaways.endTime)
        .leftJoin(
            giveawayPingRoles,
            eq(giveaways.pingRoleId, giveawayPingRoles.roleId),
        )
        .all();

    const groups = [...Map.groupBy(running, (g) => g.pingRoleId)];

    // order groups by the time until the first giveaway of the group ends
    groups.sort(
        ([_, a], [__, b]) => (a[0]?.endTime ?? 0) - (b[0]?.endTime ?? 0),
    );
    // but giveaways without a ping role go first, so they don't look like part of another group
    groups.sort(([a], [b]) => Number(a !== null) - Number(b !== null));

    return groups.flatMap(([roleId, list]) => {
        const lines = list.map(
            (g) =>
                `- **[${g.title}](${g.announcementUrl})**\n    - *Ends <t:${Math.floor((g.endTime ?? 0) / 1000)}:R>* | *Host: <@${g.creatorId}>*`,
        );

        return roleId
            ? [`### ${list[0]?.alias || `<@&${roleId}>`}`, ...lines]
            : lines;
    });
}

export async function updateEntryCount(uuid: string) {
    const entries = getEntries(uuid);
    const g = db.query.giveaways
        .findFirst({ where: eq(giveaways.uuid, uuid) })
        .sync();
    const channel = await fetchKvChannelOrNull('giveawayChannelId');

    if (
        !g ||
        !g.announcementMessageId ||
        g.status !== 'active' ||
        !channel ||
        !channel.isTextBased()
    )
        return false;

    let message: Message | null = null;
    try {
        message = await channel.messages.fetch(g.announcementMessageId);
    } catch {
        return false;
    }
    try {
        await message.edit({
            flags: MessageFlags.IsComponentsV2,
            components: [
                giveawayContainer({
                    ...g,
                    imageUrls: g.imageUrls ? JSON.parse(g.imageUrls) : null,
                    started: true,
                    entries,
                    endTime: g.endTime!,
                    ended: false,
                }),
            ],
        });
        return true;
    } catch {
        return false;
    }
}

let giveawayListQueue: Promise<unknown> = Promise.resolve();

async function updateGiveawayList() {
    const c = await fetchKvChannelOrNull('giveawayChannelId');
    if (!c || !c.isTextBased()) return;

    const running = getRunningGiveaways();
    const previousId = db.query.keyValue
        .findFirst({ where: eq(keyValue.key, 'giveawayListMessageId') })
        .sync()?.value;

    const full = `# Running Giveaways\n${running.join('\n')}`;
    const message =
        running.length > 0
            ? full.slice(0, 3997) + (full.length > 3997 ? '...' : '')
            : '*There are no running giveaways*';

    const m = await c.send({
        flags: MessageFlags.IsComponentsV2,
        components: [
            buildContainer({
                text: message,
            }),
        ],
        allowedMentions: { parse: [] },
    });

    db.insert(keyValue)
        .values({ key: 'giveawayListMessageId', value: m.id })
        .onConflictDoUpdate({
            target: keyValue.key,
            set: { value: m.id },
        })
        .run();

    if (!previousId) return;

    try {
        await (await c.messages.fetch(previousId)).delete();
    } catch {
        // doesn't matter if it doesn't exist
    }
}

export function sendGiveawayList(): Promise<void> {
    // Serialize calls so concurrent updates can't leave duplicate list messages
    const update = giveawayListQueue.then(updateGiveawayList);
    giveawayListQueue = update.catch(() => {});
    return update;
}

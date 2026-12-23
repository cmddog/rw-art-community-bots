import {
    type AutocompleteInteraction,
    ChannelType,
    type ChatInputCommandInteraction,
    MessageFlags,
    PermissionFlagsBits,
    SlashCommandBuilder,
} from 'discord.js';
import {
    buildContainer,
    containerDisplay,
    fetchKvChannelOrNull,
    fireAndForget,
    reply,
    serverLog,
    verifyChannelSendPermission,
} from '../../utils.js';
import { db } from '../../db/client.js';
import {
    giveawayParticipants,
    giveawayPingRoles,
    giveaways,
    keyValue,
} from '../../db/schema.js';
import { and, eq } from 'drizzle-orm';
import { logger } from '../../logger.js';
import { giveawayAutocomplete } from '../giveaway/giveaway.js';
import {
    cancelScheduledAction,
    scheduleGiveawayAction,
} from '../../giveawayActionHandler.js';
import {
    getEntries,
    getPingRoles,
    giveawayContainer,
    MAX_PING_ROLES,
    sendGiveawayList,
    updateWinnersMessage,
} from '../../giveaways.utils.js';

export const data = new SlashCommandBuilder()
    .setName('giveaway-mod')
    .setDescription('Moderator only commands for giveaways')
    .setDefaultMemberPermissions(
        PermissionFlagsBits.ManageChannels | PermissionFlagsBits.ManageRoles,
    )
    .addSubcommand((s) =>
        s
            .setName('set-giveaway-channel')
            .setDescription('Set the channel where giveaways are sent')
            .addChannelOption((o) =>
                o
                    .setName('channel')
                    .setDescription('The channel')
                    .addChannelTypes(ChannelType.GuildText)
                    .setRequired(true),
            ),
    )
    .addSubcommand((s) =>
        s
            .setName('toggle-giveaway-role')
            .setDescription('Determine the roles people can ping for giveaways')
            .addRoleOption((o) =>
                o
                    .setName('role')
                    .setDescription(
                        'The role to add to or removed from the list',
                    )
                    .setRequired(true),
            ),
    )
    .addSubcommand((s) =>
        s
            .setName('end')
            .setDescription(
                'Ends a giveaway immediately, going through the normal ending logic',
            )
            .addStringOption((o) =>
                o
                    .setName('uuid')
                    .setDescription("The giveaway's uuid")
                    .setAutocomplete(true)
                    .setRequired(true),
            ),
    )
    .addSubcommand((s) =>
        s
            .setName('force-complete')
            .setDescription(
                "Immediately mark a giveaway as completed. If it's still active this won't pick winners",
            )
            .addStringOption((o) =>
                o
                    .setName('uuid')
                    .setDescription("The giveaway's uuid")
                    .setAutocomplete(true)
                    .setRequired(true),
            ),
    )
    .addSubcommand((s) =>
        s
            .setName('set-role-alias')
            .setDescription(
                'Set the alias for a ping role, used in the list. Type "-" to clear',
            )
            .addRoleOption((o) =>
                o
                    .setName('role')
                    .setDescription('The role to set the alias for')
                    .setRequired(true),
            )
            .addStringOption((o) =>
                o
                    .setName('alias')
                    .setDescription('The alias to set for the role')
                    .setRequired(true),
            ),
    )
    .addSubcommand((s) =>
        s
            .setName('resend-list')
            .setDescription('Resends the sticky giveaway list'),
    );

export async function execute(interaction: ChatInputCommandInteraction) {
    switch (interaction.options.getSubcommand(true)) {
        case 'set-giveaway-channel':
            return setChannel(interaction);
        case 'toggle-giveaway-role':
            return toggleRole(interaction);
        case 'end':
            return end(interaction);
        case 'force-complete':
            return forceComplete(interaction);
        case 'set-role-alias':
            return setRoleAlias(interaction);
        case 'resend-list':
            await interaction.deferReply();
            await sendGiveawayList();
            return interaction.editReply(
                containerDisplay({
                    text: 'List resent',
                    color: 'primary',
                }),
            );
        default: {
            console.error(
                `giveaway-mod ran with unknown subcommand: `,
                interaction.options.getSubcommand(),
            );
            return interaction.reply(
                containerDisplay(
                    { text: 'Unknown subcommand', color: 'error' },
                    MessageFlags.Ephemeral,
                ),
            );
        }
    }
}

export async function autocomplete(interaction: AutocompleteInteraction) {
    return giveawayAutocomplete(interaction);
}

async function setChannel(interaction: ChatInputCommandInteraction) {
    const channel = interaction.options.getChannel('channel', true, [
        ChannelType.GuildText,
    ]);

    if (!(await verifyChannelSendPermission(interaction, channel))) return;

    db.insert(keyValue)
        .values({ key: 'giveawayChannelId', value: channel.id })
        .onConflictDoUpdate({
            target: keyValue.key,
            set: { value: channel.id },
        })
        .run();

    logger.info(`[G] Giveaway channel set to ${channel.id}`);

    return interaction.reply(
        containerDisplay({
            text: `Giveaways will now be sent to ${channel}`,
            color: 'primary',
        }),
    );
}

async function toggleRole(interaction: ChatInputCommandInteraction) {
    const role = interaction.options.getRole('role', true);

    await getPingRoles();

    const result = db.transaction((tx) => {
        const deleted = tx
            .delete(giveawayPingRoles)
            .where(eq(giveawayPingRoles.roleId, role.id))
            .returning({ roleId: giveawayPingRoles.roleId })
            .all();

        if (deleted.length > 0) return 'removed' as const;

        const count = tx
            .select({ roleId: giveawayPingRoles.roleId })
            .from(giveawayPingRoles)
            .all().length;
        if (count >= MAX_PING_ROLES) return 'limit' as const;

        tx.insert(giveawayPingRoles).values({ roleId: role.id }).run();
        return 'added' as const;
    });

    if (result === 'limit') {
        return interaction.reply(
            containerDisplay({
                text: `You can only configure up to ${MAX_PING_ROLES} ping roles`,
                color: 'error',
            }),
        );
    }

    logger.info(`[G] Giveaway ping role ${role.name} (${role.id}) ${result}`);

    return interaction.reply(
        containerDisplay({
            text:
                result === 'added'
                    ? `${role} can now be pinged for giveaways`
                    : `${role} can no longer be pinged for giveaways`,
            color: 'primary',
        }),
    );
}

async function end(interaction: ChatInputCommandInteraction) {
    const g = db.query.giveaways
        .findFirst({
            where: eq(
                giveaways.uuid,
                interaction.options.getString('uuid', true),
            ),
        })
        .sync();
    if (!g) {
        return reply(
            interaction,
            containerDisplay({
                text: "That giveaway doesn't exist",
                color: 'error',
            }),
        );
    }
    if (g.status !== 'active') {
        return reply(
            interaction,
            containerDisplay({
                text: "That giveaway isn't active, so it can't be ended",
                color: 'error',
            }),
        );
    }

    const now = Date.now();
    db.update(giveaways)
        .set({ endTime: now })
        .where(eq(giveaways.uuid, g.uuid))
        .run();
    scheduleGiveawayAction(g.uuid, now);

    fireAndForget(
        serverLog([
            buildContainer({
                text: `Giveaway **${g.title}** ended prematurely by <@${interaction.user.id}>`,
            }),
        ]),
    );
    return interaction.reply(
        containerDisplay({
            text: `Ending giveaway **${g.title}**`,
            color: 'primary',
        }),
    );
}

async function forceComplete(interaction: ChatInputCommandInteraction) {
    const g = db.query.giveaways
        .findFirst({
            where: eq(
                giveaways.uuid,
                interaction.options.getString('uuid', true),
            ),
        })
        .sync();
    if (!g) {
        return reply(
            interaction,
            containerDisplay({
                text: "That giveaway doesn't exist",
                color: 'error',
            }),
        );
    }
    if (g.status === 'completed' || g.status === 'pending') {
        return reply(
            interaction,
            containerDisplay({
                text: 'That giveaway is already completed or still pending',
            }),
        );
    }

    const wasEnding = g.status === 'ending';
    const winnerIds = wasEnding
        ? db.query.giveawayParticipants
              .findMany({
                  where: and(
                      eq(giveawayParticipants.giveawayId, g.uuid),
                      eq(giveawayParticipants.won, true),
                  ),
              })
              .sync()
              .map((p) => p.userId)
        : [];

    const now = Date.now();
    const endTime = wasEnding ? (g.endTime ?? now) : now;
    db.transaction((tx) => {
        tx.update(giveaways)
            .set({ status: 'completed', endTime, fullyCompletedTime: now })
            .where(eq(giveaways.uuid, g.uuid))
            .run();

        if (wasEnding)
            tx.update(giveawayParticipants)
                .set({ claimed: true })
                .where(
                    and(
                        eq(giveawayParticipants.giveawayId, g.uuid),
                        eq(giveawayParticipants.won, true),
                    ),
                )
                .run();
    });
    cancelScheduledAction(g.uuid);

    try {
        const channel = await fetchKvChannelOrNull('giveawayChannelId');
        if (channel?.isTextBased())
            await (
                await channel.messages.fetch(g.announcementMessageId ?? '-1')
            ).edit({
                flags: MessageFlags.IsComponentsV2,
                components: [
                    giveawayContainer({
                        ...g,
                        imageUrls: g.imageUrls ? JSON.parse(g.imageUrls) : null,
                        started: true,
                        ended: true,
                        entries: getEntries(g.uuid),
                        endTime,
                        winners: winnerIds,
                    }),
                ],
            });
    } catch {}

    if (wasEnding && !(await updateWinnersMessage(g.uuid, winnerIds, [])))
        logger.error(
            `[G] Force-completed giveaway ${g.title} (${g.uuid}), but failed to update its winners message`,
        );

    if (g.status === 'active') fireAndForget(sendGiveawayList());

    fireAndForget(
        serverLog([
            buildContainer({
                text: `Giveaway **${g.title}** forcefully completed by <@${interaction.user.id}>`,
            }),
        ]),
    );
    return interaction.reply(
        containerDisplay({
            text: `Giveaway **${g.title}** was forcefully completed`,
            color: 'primary',
        }),
    );
}

async function setRoleAlias(interaction: ChatInputCommandInteraction) {
    const role = interaction.options.getRole('role', true);
    const alias = interaction.options.getString('alias', true);

    if (
        !db.query.giveawayPingRoles
            .findFirst({ where: eq(giveawayPingRoles.roleId, role.id) })
            .sync()
    ) {
        return reply(
            interaction,
            containerDisplay({ text: 'Invalid role', color: 'error' }),
        );
    }

    const a = alias === '-' ? null : alias;
    db.update(giveawayPingRoles)
        .set({ alias: a })
        .where(eq(giveawayPingRoles.roleId, role.id))
        .run();

    logger.info(`[G] Alias of ${role.id} set to '${a}'`);

    return interaction.reply({
        flags: MessageFlags.IsComponentsV2,
        components: [
            buildContainer({
                text: `Alias of <@&${role.id}> ${a ? `set to ${a}` : 'unset'}`,
                color: 'primary',
            }),
        ],
        allowedMentions: { parse: [] },
    });
}

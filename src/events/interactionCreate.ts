import {
    ButtonBuilder,
    ButtonInteraction,
    ButtonStyle,
    ComponentType,
    ContainerBuilder,
    Events,
    type Interaction,
    MessageFlags,
    SectionBuilder,
} from 'discord.js';
import {
    buildTextDisplay,
    containerDisplay,
    deferReply,
    isAutocompleteCommand,
    reply,
} from '../utils.js';
import { handleStart } from '../commands/giveaway/handleStart.js';
import { logger } from '../logger.js';
import { db } from '../db/client.js';
import { giveawayParticipants, giveaways } from '../db/schema.js';
import { and, eq } from 'drizzle-orm';
import { updateEntryCount, updateWinnersMessage } from '../giveaways.utils.js';
import { cancelScheduledAction } from '../giveawayActionHandler.js';

export const name = Events.InteractionCreate;

export async function execute(interaction: Interaction) {
    if (
        !interaction.isChatInputCommand() &&
        !interaction.isAutocomplete() &&
        !interaction.isButton()
    )
        return;

    if (interaction.isButton()) {
        if (interaction.customId.startsWith('giveaway')) {
            try {
                await handleGiveawayButton(interaction);
            } catch (error) {
                console.error(error);
                const errorResponse = containerDisplay(
                    {
                        text: 'There was an error while handling this button.',
                        color: 'error',
                    },
                    MessageFlags.Ephemeral,
                );
                try {
                    if (interaction.replied || interaction.deferred) {
                        await interaction.followUp(errorResponse);
                    } else {
                        await interaction.reply(errorResponse);
                    }
                } catch (replyError) {
                    logger.error(
                        'Failed to send error response for button interaction:',
                        replyError,
                    );
                }
            }
            return;
        } else return;
    }

    const command = interaction.client.commands.get(interaction.commandName);

    if (!command) {
        logger.error(
            `No command matching ${interaction.commandName} was found.`,
        );
        return;
    }

    if (interaction.isChatInputCommand()) {
        try {
            await command.execute(interaction);
        } catch (error) {
            console.error(error);
            const errorResponse = containerDisplay(
                {
                    text: 'There was an error while executing this command.',
                    color: 'error',
                },
                MessageFlags.Ephemeral,
            );
            try {
                if (interaction.replied || interaction.deferred) {
                    await interaction.followUp(errorResponse);
                } else {
                    await interaction.reply(errorResponse);
                }
            } catch (replyError) {
                logger.error(
                    'Failed to send error response for command interaction:',
                    replyError,
                );
            }
        }
    } else if (interaction.isAutocomplete()) {
        try {
            if (isAutocompleteCommand(command)) {
                await command.autocomplete(interaction);
            } else {
                logger.error(
                    `Missing autocomplete handler for ${interaction.commandName}`,
                );
                await interaction.respond([]);
            }
        } catch (error) {
            console.error(error);
        }
    }
}

async function handleGiveawayButton(interaction: ButtonInteraction) {
    const [, uuid, action] = interaction.customId.split(':');
    if (!uuid || !action) throw new Error('Invalid customId');
    const giveawayQuery = db.query.giveaways.findFirst({
        where: eq(giveaways.uuid, uuid),
    });
    const giveaway = giveawayQuery.sync();
    if (!giveaway)
        return reply(
            interaction,
            containerDisplay({
                text: 'That giveaway no longer exists',
                color: 'error',
            }),
        );

    switch (action) {
        case 'start': {
            return handleStart(interaction);
        }
        case 'entries': {
            const entries = db.query.giveawayParticipants
                .findMany({
                    columns: { userId: true },
                    where: eq(giveawayParticipants.giveawayId, uuid),
                })
                .sync();
            if (entries.length === 0) {
                return reply(
                    interaction,
                    containerDisplay({ text: 'There are no entries' }),
                );
            }
            return reply(interaction, {
                ...containerDisplay({
                    text: formatParticipantList(
                        giveaway.title,
                        entries.map((e) => e.userId),
                    ),
                }),
                allowedMentions: { parse: [] },
            });
        }
        case 'enter': {
            if (giveaway.status !== 'active') {
                return reply(
                    interaction,
                    containerDisplay({
                        text: 'You can no longer change your entry to that giveaway',
                        color: 'error',
                    }),
                );
            }

            const entryQuery = db.query.giveawayParticipants.findFirst({
                where: and(
                    eq(giveawayParticipants.giveawayId, uuid),
                    eq(giveawayParticipants.userId, interaction.user.id),
                ),
            });

            if (!!entryQuery.sync()) {
                try {
                    const getContainer = (loading: boolean): ContainerBuilder =>
                        new ContainerBuilder().addSectionComponents(
                            new SectionBuilder()
                                .addTextDisplayComponents(
                                    buildTextDisplay(
                                        'You have already entered this giveaway. If you would like to retract your entry, click the button to the side',
                                    ),
                                )
                                .setButtonAccessory(
                                    new ButtonBuilder()
                                        .setCustomId(`leave:${uuid}`)
                                        .setLabel(
                                            loading
                                                ? 'Leaving Giveaway...'
                                                : 'Leave Giveaway',
                                        )
                                        .setStyle(ButtonStyle.Danger)
                                        .setDisabled(loading),
                                ),
                        );

                    const response = await reply(interaction, {
                        flags: MessageFlags.IsComponentsV2,
                        components: [getContainer(false)],
                    });
                    const message = await response.fetch();
                    const btn = await message.awaitMessageComponent({
                        time: 60_000,
                        componentType: ComponentType.Button,
                        filter: (i) =>
                            i.customId === `leave:${uuid}` &&
                            i.user.id === interaction.user.id,
                    });

                    const g = giveawayQuery.sync();
                    if (!g || g.status !== 'active') {
                        return btn.update(
                            containerDisplay({
                                text: 'You can no longer edit your entry for that giveaway',
                                color: 'error',
                            }),
                        );
                    } else if (!!entryQuery.sync()) {
                        await btn.update({
                            flags: MessageFlags.IsComponentsV2,
                            components: [getContainer(true)],
                        });

                        db.delete(giveawayParticipants)
                            .where(
                                and(
                                    eq(giveawayParticipants.giveawayId, uuid),
                                    eq(
                                        giveawayParticipants.userId,
                                        interaction.user.id,
                                    ),
                                ),
                            )
                            .run();
                        await updateEntryCount(uuid);

                        return btn.editReply(
                            containerDisplay({
                                text: 'Your entry was successfully removed',
                                color: 'primary',
                            }),
                        );
                    } else {
                        return btn.update(
                            containerDisplay({
                                text: "You've already left the giveaway",
                            }),
                        );
                    }
                } catch {
                    return interaction.editReply(
                        containerDisplay({ text: 'Interaction timed out' }),
                    );
                }
            } else {
                await deferReply(interaction);
                db.insert(giveawayParticipants)
                    .values({ giveawayId: uuid, userId: interaction.user.id })
                    .run();
                await updateEntryCount(uuid);
                return interaction.editReply(
                    containerDisplay({
                        text: 'You have successfully entered the giveaway! If you would like to retract your entry at any time, click the Enter button again',
                        color: 'primary',
                    }),
                );
            }
        }
        case 'claim': {
            let winners = db.query.giveawayParticipants
                .findMany({
                    where: and(
                        eq(giveawayParticipants.giveawayId, uuid),
                        eq(giveawayParticipants.won, true),
                    ),
                })
                .sync();
            const winner = winners.find(
                (w) => w.userId === interaction.user.id,
            );

            if (!winner)
                return reply(
                    interaction,
                    containerDisplay({
                        text: "You didn't win this giveaway, so there is nothing to claim",
                    }),
                );

            if (winner.claimed)
                return reply(
                    interaction,
                    containerDisplay({
                        text: "You've already claimed your win",
                    }),
                );

            await deferReply(interaction);

            let pendingIds: string[] = [];
            db.transaction((tx) => {
                tx.update(giveawayParticipants)
                    .set({ claimed: true })
                    .where(
                        and(
                            eq(giveawayParticipants.giveawayId, uuid),
                            eq(
                                giveawayParticipants.userId,
                                interaction.user.id,
                            ),
                        ),
                    )
                    .run();
                winners = tx.query.giveawayParticipants
                    .findMany({
                        where: and(
                            eq(giveawayParticipants.giveawayId, uuid),
                            eq(giveawayParticipants.won, true),
                        ),
                    })
                    .sync();
                pendingIds = winners
                    .filter((w) => !w.claimed)
                    .map((w) => w.userId);
                if (pendingIds.length === 0) {
                    tx.update(giveaways)
                        .set({
                            status: 'completed',
                            fullyCompletedTime: Date.now(),
                        })
                        .where(eq(giveaways.uuid, uuid))
                        .run();
                }
            });

            if (pendingIds.length === 0) cancelScheduledAction(uuid);

            if (
                !(await updateWinnersMessage(
                    uuid,
                    winners.map((w) => w.userId),
                    pendingIds,
                ))
            )
                return interaction.editReply(
                    containerDisplay({
                        text: 'Your claim was recorded, but I failed to update the winners message. Please let a staff member know',
                        color: 'error',
                    }),
                );

            return interaction.editReply(
                containerDisplay({
                    text: 'Your win was successfully claimed!',
                    color: 'primary',
                }),
            );
        }
        default:
            return reply(
                interaction,
                containerDisplay({ text: 'Unknown action', color: 'error' }),
            );
    }
}

function formatParticipantList(title: string, userIds: string[]): string {
    const header = `## Participants of ${title}`;
    const lines = userIds.map((id) => `- <@${id}>`);
    const full = [header, ...lines].join('\n');
    if (full.length <= 4000) return full;

    let shown = lines.length;
    let shownLength = full.length;
    while (shown > 0) {
        shown--;
        shownLength -= lines[shown]!.length + 1;
        const suffix = `- and ${lines.length - shown} more`;
        if (shownLength + 1 + suffix.length <= 4000) {
            return [header, ...lines.slice(0, shown), suffix].join('\n');
        }
    }
    return header;
}

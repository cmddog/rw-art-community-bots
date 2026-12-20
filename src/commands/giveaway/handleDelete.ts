import {
    type ChatInputCommandInteraction,
    MessageFlags,
    PermissionFlagsBits,
    type RepliableInteraction,
} from 'discord.js';
import { db } from '../../db/client.js';
import { eq } from 'drizzle-orm';
import { giveaways, keyValue } from '../../db/schema.js';
import {
    containerDisplay,
    fireAndForget,
    reply,
    showConfirmContainer,
} from '../../utils.js';
import {
    sendGiveawayList,
    showModConfirmButtons,
} from '../../giveaways.utils.js';
import { logger } from '../../logger.js';
import { cancelScheduledAction } from '../../giveawayActionHandler.js';

export async function handleDelete(
    interaction: ChatInputCommandInteraction,
): Promise<unknown> {
    const uuid = interaction.options.getString('id', true);

    const giveawayQuery = db.query.giveaways.findFirst({
        where: eq(giveaways.uuid, uuid),
    });
    const giveaway = giveawayQuery.sync();

    if (!giveaway) {
        return reply(
            interaction,
            containerDisplay({
                text: 'There is no giveaway with that id',
                color: 'error',
            }),
        );
    }

    let activeInteraction: RepliableInteraction = interaction;
    const isMod = interaction.memberPermissions?.has(
        PermissionFlagsBits.ManageMessages,
    );
    const isOtherUsersGiveaway = giveaway.creatorId !== interaction.user.id;
    const ephemeralReply =
        !isOtherUsersGiveaway && giveaway.status === 'pending';
    const started = giveaway.status !== 'pending';

    if (isOtherUsersGiveaway) {
        if (!isMod) {
            return reply(
                interaction,
                containerDisplay({
                    text: "You can't delete another user's giveaway",
                    color: 'error',
                }),
            );
        } else {
            const confirm = await showModConfirmButtons(interaction, 'delete');
            if (!confirm) return;
            activeInteraction = confirm;
        }
    }

    let warning = '';
    if (started) {
        if (!isMod) {
            return reply(
                activeInteraction,
                containerDisplay({
                    text: "You can't delete a giveaway that has already started. If you need to anyway, ask a moderator",
                    color: 'error',
                }),
            );
        } else {
            const confirm = await showConfirmContainer(
                activeInteraction,
                `## That giveaway is currently ${giveaway.status}. Are you certain you want to delete it?\nThis will also delete the announcement and the winners message if applicable`,
                false,
            );
            if (!confirm) return;
            activeInteraction = confirm;
            if (!giveawayQuery.sync())
                return activeInteraction.reply(
                    containerDisplay({
                        text: 'That giveaway no longer exists',
                        color: 'error',
                    }),
                );
        }

        const kv = db.query.keyValue
            .findFirst({ where: eq(keyValue.key, 'giveawayChannelId') })
            .sync();

        if (!kv) {
            warning =
                " Its messages weren't deleted, because there is no giveaway channel set";
        } else {
            const channel = await activeInteraction.guild?.channels
                .fetch(kv.value)
                .catch(() => null);

            if (!channel || !channel.isTextBased()) {
                warning =
                    " Its messages weren't deleted, because I couldn't find the giveaway announcement channel";
            } else {
                const announcementId = giveaway.announcementMessageId!;
                const winnerMessageId = giveaway.winnersMessageId;

                fireAndForget(
                    channel.messages
                        .fetch(announcementId)
                        .then((m) => m.delete()),
                );
                if (winnerMessageId) {
                    fireAndForget(
                        channel.messages
                            .fetch(winnerMessageId)
                            .then((m) => m.delete()),
                    );
                }
            }
        }
    }

    db.delete(giveaways).where(eq(giveaways.uuid, uuid)).run();
    logger.info(
        `[G] Deleted giveaway: '${giveaway.title}'${isOtherUsersGiveaway ? ` by ${interaction.user.username} (${interaction.user.id})` : ''}`,
    );
    cancelScheduledAction(uuid);

    if (giveaway.status === 'active') fireAndForget(sendGiveawayList());

    return activeInteraction.reply(
        containerDisplay(
            {
                text: `Giveaway **${giveaway.title}** deleted${started && !warning ? ' along with its messages.' : '.'}${warning}`,
                color: 'primary',
            },
            ephemeralReply ? MessageFlags.Ephemeral : 0,
        ),
    );
}

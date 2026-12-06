import { type ChatInputCommandInteraction, MessageFlags } from 'discord.js';
import { db } from '../../db/client.js';
import { giveaways } from '../../db/schema.js';
import { eq } from 'drizzle-orm';
import { buildContainer } from '../../utils.js';
import { getRunningGiveaways } from '../../giveaways.utils.js';

export async function handleList(
    interaction: ChatInputCommandInteraction,
): Promise<unknown> {
    const mine = interaction.options.getBoolean('mine');

    let list: string[];
    if (mine) {
        const userGiveaways = db
            .select({
                title: giveaways.title,
                pingRoleId: giveaways.pingRoleId,
                announcementUrl: giveaways.announcementMessageUrl,
                status: giveaways.status,
            })
            .from(giveaways)
            .where(eq(giveaways.creatorId, interaction.user.id))
            .orderBy(giveaways.status, giveaways.endTime)
            .all();

        list = userGiveaways.map(
            (g) =>
                `**${g.status}** – ${g.title}` +
                (g.status !== 'pending'
                    ? ` ([Jump](${g.announcementUrl}))`
                    : ''),
        );
    } else {
        list = getRunningGiveaways();
    }

    return interaction.reply({
        flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral,
        allowedMentions: { parse: [] },
        components: [
            list.length === 0
                ? buildContainer({
                      text: mine
                          ? 'You have no giveaways'
                          : 'There are no running giveaways',
                  })
                : buildContainer({
                      text: `## Current Giveaways\n${list.join('\n')}`,
                  }),
        ],
    });
}

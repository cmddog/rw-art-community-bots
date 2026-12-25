import {
    ActionRowBuilder,
    ButtonBuilder,
    ButtonStyle,
    type ChatInputCommandInteraction,
    ComponentType,
    MessageFlags,
    SectionBuilder,
} from 'discord.js';
import { db } from '../../db/client.js';
import { triggers, triggerSubscribers } from '../../db/schema.js';
import { and, asc, count, desc, eq } from 'drizzle-orm';
import {
    buildContainer,
    buildTextDisplay,
    containerDisplay,
    reply,
} from '../../utils.js';
import { max } from 'drizzle-orm/sql/functions/aggregate';
import { subscribeToTrigger } from './trigger.js';

export async function handleList(
    interaction: ChatInputCommandInteraction,
): Promise<unknown> {
    const PAGE_SIZE = 5;
    const mine = interaction.options.getBoolean('mine');

    const subscribers = count().as('subscribers');
    const all = db
        .select({
            name: triggers.name,
            description: triggers.description,
            subscribers,
            isSubscribed: max(
                eq(triggerSubscribers.userId, interaction.user.id),
            ).mapWith(Boolean),
        })
        .from(triggers)
        .innerJoin(
            triggerSubscribers,
            eq(triggerSubscribers.triggerName, triggers.name),
        )
        .groupBy(triggers.name)
        .orderBy(desc(subscribers), asc(triggers.name))
        .all();
    let filtered = mine ? all.filter((t) => t.isSubscribed) : all;

    if (filtered.length === 0)
        return reply(
            interaction,
            containerDisplay({
                text: mine
                    ? "You aren't subscribed to any triggers yet"
                    : 'No triggers yet',
            }),
        );

    const pages = Math.ceil(filtered.length / PAGE_SIZE);
    let page = 0;

    const buildContent = (p: number, disabled: boolean = false) => {
        const page = filtered.slice(p * PAGE_SIZE, (p + 1) * PAGE_SIZE);
        const components = [];

        if (mine) components.push(buildTextDisplay('## Your Triggers'));
        else
            components.push(
                buildTextDisplay(
                    'This is a list of triggers that one or more individuals in this server have relating to any content. ' +
                        'If you post something in any gallery or discussion, please make sure it is spoilered (and you ' +
                        'specify what the trigger is) if it contains any of the following:',
                ),
            );

        page.forEach((t) => {
            components.push(
                buildContainer().addSectionComponents(
                    new SectionBuilder()
                        .addTextDisplayComponents(
                            ...(t.isSubscribed
                                ? [buildTextDisplay('sᴜʙsᴄʀɪʙᴇᴅ')]
                                : []),
                            buildTextDisplay(`**${t.name}**\n${t.description}`),
                        )
                        .setButtonAccessory(
                            new ButtonBuilder()
                                .setLabel(`${t.subscribers}`)
                                .setStyle(
                                    t.isSubscribed
                                        ? ButtonStyle.Secondary
                                        : ButtonStyle.Primary,
                                )
                                .setCustomId(
                                    `${t.isSubscribed ? 'un' : ''}subscribe:${t.name}`,
                                )
                                .setDisabled(disabled),
                        ),
                ),
            );
        });

        if (pages > 1) {
            components.push(
                buildTextDisplay(
                    `*Showing ${page.length} of ${filtered.length} · Page ${p + 1} of ${pages}*`,
                ),
            );
            components.push(
                new ActionRowBuilder<ButtonBuilder>().addComponents(
                    new ButtonBuilder()
                        .setCustomId('prev')
                        .setLabel('◀')
                        .setStyle(ButtonStyle.Secondary)
                        .setDisabled(p === 0 || disabled),
                    new ButtonBuilder()
                        .setCustomId('next')
                        .setLabel('▶')
                        .setStyle(ButtonStyle.Secondary)
                        .setDisabled(p === pages - 1 || disabled),
                ),
            );
        }

        return components;
    };

    const message = await reply(interaction, {
        components: [...buildContent(page)],
        flags: MessageFlags.IsComponentsV2,
    });

    const collector = message.createMessageComponentCollector({
        time: 180_000,
        componentType: ComponentType.Button,
        filter: (i) => i.user.id === interaction.user.id,
    });

    collector.on('collect', async (i) => {
        const [action, name] = i.customId.split(':');
        if (action === 'subscribe' && name) {
            subscribeToTrigger(name, interaction.user.id);
            const trigger = filtered.find((t) => t.name === name);
            if (trigger) {
                trigger.isSubscribed = true;
                trigger.subscribers++;
            }
        } else if (action === 'unsubscribe' && name) {
            db.delete(triggerSubscribers)
                .where(
                    and(
                        eq(triggerSubscribers.triggerName, name),
                        eq(triggerSubscribers.userId, interaction.user.id),
                    ),
                )
                .run();
            const trigger = filtered.find((t) => t.name === name);
            if (trigger) {
                trigger.isSubscribed = false;
                trigger.subscribers--;
            }
        } else if (action === 'prev') page--;
        else page++;
        console.log(`${action}:${name}`);
        await i.update({ components: [...buildContent(page)] });
    });

    collector.on('end', () =>
        interaction.editReply({ components: [...buildContent(page, true)] }),
    );
    return;
}

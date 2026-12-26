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
    fireAndForget,
    reply,
} from '../../utils.js';
import { max } from 'drizzle-orm/sql/functions/aggregate';
import { subscribeToTrigger } from './trigger.js';

const DELETED_DESCRIPTION =
    '*This trigger was deleted. Use the /trigger subscribe command if you want to recreate it*';
const LAST_SUBSCRIBER_NOTE =
    '*You are the last subscriber, please use /trigger unsubscribe if you want to unsubscribe from this trigger*';

export async function handleList(
    interaction: ChatInputCommandInteraction,
): Promise<unknown> {
    const PAGE_SIZE = 5;
    const mine = interaction.options.getBoolean('mine');

    const subscribers = count(triggerSubscribers.userId).as('subscribers');
    const statement = db
        .select({
            name: triggers.name,
            description: triggers.description,
            subscribers,
            isSubscribed: max(
                eq(triggerSubscribers.userId, interaction.user.id),
            ).mapWith(Boolean),
        })
        .from(triggers)
        .leftJoin(
            triggerSubscribers,
            eq(triggerSubscribers.triggerName, triggers.name),
        )
        .groupBy(triggers.name)
        .orderBy(desc(subscribers), asc(triggers.name));

    type ListItem = {
        name: string;
        description: string;
        subscribers: number;
        isSubscribed: boolean;
        deleted: boolean;
    };

    const all: ListItem[] = statement
        .all()
        .map((t) => ({ ...t, deleted: false }));
    const filtered = mine ? all.filter((t) => t.isSubscribed) : all;

    const refresh = () => {
        const current = new Map(statement.all().map((t) => [t.name, t]));
        filtered.forEach((item) => {
            const fresh = current.get(item.name);
            if (!fresh) {
                item.deleted = true;
                item.subscribers = 0;
                item.isSubscribed = false;
                return;
            }
            if (item.deleted) return;
            item.description = fresh.description;
            item.subscribers = fresh.subscribers;
            item.isSubscribed = fresh.isSubscribed;
        });
    };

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
        const pageItems = filtered.slice(p * PAGE_SIZE, (p + 1) * PAGE_SIZE);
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

        pageItems.forEach((t) => {
            const isLastSubscriber = t.isSubscribed && t.subscribers <= 1;
            const description = t.deleted
                ? DELETED_DESCRIPTION
                : isLastSubscriber
                  ? `${t.description}\n${LAST_SUBSCRIBER_NOTE}`
                  : t.description;
            components.push(
                buildContainer().addSectionComponents(
                    new SectionBuilder()
                        .addTextDisplayComponents(
                            ...(t.isSubscribed
                                ? [buildTextDisplay('sᴜʙsᴄʀɪʙᴇᴅ')]
                                : []),
                            buildTextDisplay(`**${t.name}**\n${description}`),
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
                                .setDisabled(
                                    disabled || t.deleted || isLastSubscriber,
                                ),
                        ),
                ),
            );
        });

        if (pages > 1) {
            components.push(
                buildTextDisplay(
                    `*Showing ${pageItems.length} of ${filtered.length} · Page ${p + 1} of ${pages}*`,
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
        refresh();
        const [action, name] = i.customId.split(':');

        if (action === 'prev') page--;
        else if (action === 'next') page++;
        else if (name) {
            const item = filtered.find((t) => t.name === name);
            if (item && !item.deleted) {
                if (action === 'subscribe') {
                    const exists = db.query.triggers
                        .findFirst({
                            where: eq(triggers.name, name),
                        })
                        .sync();
                    if (exists) {
                        subscribeToTrigger(name, interaction.user.id);
                    }
                } else if (action === 'unsubscribe') {
                    if (item.isSubscribed && item.subscribers > 1) {
                        db.delete(triggerSubscribers)
                            .where(
                                and(
                                    eq(triggerSubscribers.triggerName, name),
                                    eq(
                                        triggerSubscribers.userId,
                                        interaction.user.id,
                                    ),
                                ),
                            )
                            .run();
                    }
                }
            }
        }

        refresh();
        await i.update({ components: [...buildContent(page)] });
    });

    collector.on('end', () => {
        refresh();
        fireAndForget(
            interaction.editReply({
                components: [...buildContent(page, true)],
            }),
        );
    });
    return;
}

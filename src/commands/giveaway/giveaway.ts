import {
    type AutocompleteInteraction,
    ChatInputCommandInteraction,
    PermissionFlagsBits,
    SlashCommandBooleanOption,
    SlashCommandBuilder,
    SlashCommandIntegerOption,
    SlashCommandStringOption,
} from 'discord.js';
import { handleCreate } from './handleCreate.js';
import { handleStart } from './handleStart.js';
import { handleEdit } from './handleEdit.js';
import { handleDelete } from './handleDelete.js';
import { handleList } from './handleList.js';
import { db } from '../../db/client.js';
import { and, eq, like, or } from 'drizzle-orm';
import { giveaways } from '../../db/schema.js';
import { handleReroll } from './handleReroll.js';
import {
    getPingRoles,
    getRoleOptionLabel,
    MAX_PING_ROLES,
} from '../../giveaways.utils.js';

const titleOption = new SlashCommandStringOption()
    .setName('title')
    .setDescription('Title of this giveaway')
    .setMinLength(1)
    .setMaxLength(40);

const numberOfWinnersOption = new SlashCommandIntegerOption()
    .setName('number-of-winners')
    .setDescription('The number of people that can win this giveaway')
    .setMinValue(1)
    .setMaxValue(99);

const durationOption = new SlashCommandIntegerOption()
    .setName('duration')
    .setDescription('Duration of the giveaway once started')
    .setChoices(
        { name: '1 day', value: 1 },
        { name: '2 days', value: 2 },
        { name: '3 days', value: 3 },
        { name: '4 days', value: 4 },
        { name: '5 days', value: 5 },
        { name: '6 days', value: 6 },
        { name: '7 days', value: 7 },
    );

const descriptionOption = new SlashCommandStringOption()
    .setName('description')
    .setDescription('Description for this giveaway')
    .setMinLength(3)
    .setMaxLength(1000);

const pingRoleOption = new SlashCommandStringOption()
    .setName('ping-role')
    .setDescription('The role to ping when the giveaway starts')
    .setAutocomplete(true);

const postCompletionMessage = new SlashCommandStringOption()
    .setName('post-completion-message')
    .setDescription(
        'The message the bot should send after the giveaway ends, when pinging the winners',
    )
    .setMinLength(3)
    .setMaxLength(1000);

const spoilImagesOption = new SlashCommandBooleanOption()
    .setName('spoil-images')
    .setDescription('Whether images in the announcement should be spoiled');

export const data = new SlashCommandBuilder()
    .setName('giveaway')
    .setDescription('Giveaway commands')
    // ⎯⎯⎯⎯⎯ CREATE ⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯ CREATE ⎯⎯⎯⎯⎯
    .addSubcommand((s) =>
        s
            .setName('create')
            .setDescription(
                "Creates a giveaway. Opens a modal if run without the first 3 arguments. Doesn't start the giveaway",
            )
            .addStringOption(titleOption)
            .addIntegerOption(durationOption)
            .addIntegerOption(numberOfWinnersOption)
            .addStringOption(descriptionOption)
            .addStringOption(pingRoleOption)
            .addStringOption(postCompletionMessage)
            .addBooleanOption(spoilImagesOption),
    )
    // ⎯⎯⎯⎯⎯ START ⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯ START ⎯⎯⎯⎯⎯
    .addSubcommand((s) =>
        s
            .setName('start')
            .setDescription(
                'Start a giveaway, sending the announcement message in the giveaways channel',
            )
            .addStringOption((o) =>
                o
                    .setName('id')
                    .setDescription('ID of the giveaway to start')
                    .setAutocomplete(true)
                    .setRequired(true),
            ),
    )
    // ⎯⎯⎯⎯⎯ EDIT ⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯ EDIT ⎯⎯⎯⎯⎯
    .addSubcommand((s) =>
        s
            .setName('edit')
            .setDescription(
                'Edit a giveaway. Opens a modal if run without arguments',
            )
            .addStringOption((o) =>
                o
                    .setName('id')
                    .setDescription('ID of the giveaway to edit')
                    .setAutocomplete(true)
                    .setRequired(true),
            )
            .addStringOption(titleOption)
            .addIntegerOption(durationOption)
            .addIntegerOption(numberOfWinnersOption)
            .addStringOption(descriptionOption)
            .addStringOption(pingRoleOption)
            .addStringOption(postCompletionMessage)
            .addBooleanOption(spoilImagesOption),
    )
    // ⎯⎯⎯⎯⎯ DELETE ⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯ DELETE ⎯⎯⎯⎯⎯
    .addSubcommand((s) =>
        s
            .setName('delete')
            .setDescription(
                'Delete a giveaway. Cannot delete giveaways after started unless moderator',
            )
            .addStringOption((o) =>
                o
                    .setName('id')
                    .setDescription('ID of the giveaway to delete')
                    .setAutocomplete(true)
                    .setRequired(true),
            ),
    )
    // ⎯⎯⎯⎯⎯ REROLL ⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯ REROLL ⎯⎯⎯⎯⎯
    .addSubcommand((s) =>
        s
            .setName('reroll')
            .setDescription(
                'Rerolls all winners of a giveaway or only the specified users',
            )
            .addStringOption((o) =>
                o
                    .setName('id')
                    .setDescription('ID of the giveaway to reroll')
                    .setAutocomplete(true)
                    .setRequired(true),
            )
            .addStringOption((o) =>
                o
                    .setName('users')
                    .setDescription(
                        'A list of comma separated user IDs to reroll',
                    ),
            ),
    )
    // ⎯⎯⎯⎯⎯ LIST ⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯ LIST ⎯⎯⎯⎯⎯
    .addSubcommand((s) =>
        s
            .setName('list')
            .setDescription('List all currently running giveaways')
            .addBooleanOption((o) =>
                o
                    .setName('mine')
                    .setDescription(
                        'Whether it should only list your giveaways (will also list unstarted)',
                    ),
            ),
    );

const handlers: Record<
    string,
    (interaction: ChatInputCommandInteraction) => unknown
> = {
    create: handleCreate,
    start: handleStart,
    edit: handleEdit,
    delete: handleDelete,
    list: handleList,
    reroll: handleReroll,
};

export async function execute(
    interaction: ChatInputCommandInteraction,
): Promise<unknown> {
    return handlers[interaction.options.getSubcommand()]?.(interaction);
}

export async function autocomplete(
    interaction: AutocompleteInteraction,
): Promise<void> {
    return giveawayAutocomplete(interaction);
}

export async function giveawayAutocomplete(
    interaction: AutocompleteInteraction,
): Promise<void> {
    const focused = interaction.options.getFocused(true);

    if (focused.name === 'ping-role') {
        const query = focused.value.toLowerCase();
        const roles = await getPingRoles();
        return interaction.respond(
            roles
                .filter((role) => role.name.toLowerCase().includes(query))
                .slice(0, MAX_PING_ROLES)
                .map((role) => ({
                    name: getRoleOptionLabel(role),
                    value: role.id,
                })),
        );
    }

    const userId = interaction.user.id;
    const isMod =
        interaction.memberPermissions?.has(
            PermissionFlagsBits.ManageMessages,
        ) ?? false;

    const matches = db.query.giveaways
        .findMany({
            where: and(
                or(
                    like(giveaways.uuid, `%${focused.value}%`),
                    like(giveaways.title, `%${focused.value}%`),
                ),
                isMod ? undefined : eq(giveaways.creatorId, userId),
            ),
        })
        .sync();

    const own = matches.filter(
        (g) =>
            g.creatorId === userId &&
            (isMod ? true : g.status === 'pending' || g.status === 'ending'), // Non-mods should only see pending or ending giveaways. Completed can still be rerolled with UUID
    );
    const others = matches.filter((g) => g.creatorId !== userId);

    return interaction.respond(
        [...own, ...others].slice(0, 25).map((g) => ({
            name:
                g.creatorId === userId
                    ? g.title
                    : `${g.title} (creator: ${g.creatorId})`,
            value: g.uuid,
        })),
    );
}

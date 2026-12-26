import {
    type ChatInputCommandInteraction,
    MessageFlags,
    SeparatorBuilder,
} from 'discord.js';
import { buildContainer, buildTextDisplay, reply } from '../../utils.js';
import { db } from '../../db/client.js';
import { eq } from 'drizzle-orm';
import { keyValue } from '../../db/schema.js';

export async function handleHelp(
    interaction: ChatInputCommandInteraction,
): Promise<unknown> {
    const updateChannelExists = db.query.keyValue
        .findFirst({
            where: eq(keyValue.key, 'triggerUpdateChannelId'),
        })
        .sync();

    return reply(interaction, {
        flags: MessageFlags.IsComponentsV2,
        components: [
            buildTextDisplay(
                '# Trigger Warning System\n`/trigger` and its subcommands manage trigger warnings for members in this ' +
                    'server, letting anyone easily and mostly anonymously (more on this below) add and subscribe to ' +
                    'triggers. The purpose of this system is to allow people to let others know what makes them actively ' +
                    'uncomfortable, may cause them harm, or make them feel unsafe. Do not use it for anything you simply ' +
                    "rather wouldn't see. If you frequent the server it is recommended to " +
                    (updateChannelExists
                        ? `keep an eye on ${await interaction.guild!.channels.fetch(updateChannelExists.value)}`
                        : 'occasionally check the list') +
                    " and to be mindful of people's triggers by spoiling and tagging relevant imagery or topics accordingly." +
                    '\nHere is an explanation of what each command does:',
            ),
            buildContainer({
                text:
                    '**/trigger subscribe** <name> [description]\n' +
                    'Subscribes you to a trigger, creating it if it doesn’t exist yet. Triggers are shared — anyone ' +
                    'affected can subscribe, and they persist as long as at least one member is subscribed, ' +
                    'regardless of who originally created them.',
            }),
            buildContainer({
                text:
                    '**/trigger unsubscribe** <name>\n' +
                    'Unsubscribes you from a trigger. If you were the last subscriber, the trigger is deleted.',
            }),
            buildContainer({
                text:
                    '**/trigger list** [mine]\n' +
                    "Displays all triggers, or only the ones you're subscribed to if `mine` is set",
            }),
            buildContainer({
                text: '**/trigger help**\n' + 'Displays this explanation',
            }),
            buildContainer({
                text:
                    '**Editing Triggers**\n' +
                    'To avoid abuse, only staff members may edit triggers after they have been created. If you believe ' +
                    "a trigger's name or description should be adjusted for any reason, please let a staff member know.",
            }),
            new SeparatorBuilder(),
            buildTextDisplay(
                '## Anonymity\n' +
                    'Due to technical and moderational reasons we cannot assure full anonymity. We have however made ' +
                    'sure to make the system as anonymous as possible under those circumstances: The `/trigger ' +
                    'subscribe`, `unsubscribe`, `list`, and `help` commands are ephemeral, meaning you can use them ' +
                    'anywhere without other members being able to see. Uses of `/trigger subscribe` are logged ' +
                    'pseudonymously. Only Administrators have the ability to tie a pseudonym back to a member and this will ' +
                    'never be done, unless someone is abusing the system.',
            ),
            new SeparatorBuilder(),
            buildTextDisplay(
                '*If you find any bugs, please yell at <@292629679582609419> to fix them*',
            ),
        ],
    });
}

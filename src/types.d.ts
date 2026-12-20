import type {
    Attachment,
    AutocompleteInteraction,
    ChatInputCommandInteraction,
    Collection,
    InteractionEditReplyOptions,
    InteractionReplyOptions,
    MessageCreateOptions,
    SlashCommandBuilder,
    Snowflake,
} from 'discord.js';
import type { giveaways } from './db/schema.js';

declare module 'discord.js' {
    interface Client {
        commands: Collection<string, Command>;
    }
}

type Command = {
    data: SlashCommandBuilder;
    execute: (interaction: ChatInputCommandInteraction) => Promise<void>;
    autocomplete?: (interaction: AutocompleteInteraction) => Promise<void>;
};

export type AccentColor = 'error' | 'primary';

type ContainerOptions = {
    text?: string;
    color?: AccentColor;
};

type PartialMessageOptions = Pick<
    InteractionReplyOptions &
        InteractionEditReplyOptions &
        MessageCreateOptions,
    'components' | 'flags'
>;

type GiveawayMessageBase = Pick<
    typeof giveaways.$inferSelect,
    | 'title'
    | 'description'
    | 'creatorId'
    | 'numberOfWinners'
    | 'uuid'
    | 'spoilImages'
> & {
    imageUrls: string[] | undefined | null;
};

// this could probably be a bit cleaner by using GiveawayStatus but idc enough
export type GiveawayMessageData = GiveawayMessageBase &
    (
        | {
              started: false;
              ended: false;
              duration: number;
          }
        | ({
              started: true;
              endTime: number;
              entries: number;
              pingRoleId: Snowflake | undefined | null;
          } & (
              | {
                    ended: false;
                }
              | { ended: true; winners: string[] }
          ))
    );

export type GiveawayInput = {
    title?: string | null;
    duration?: number | null;
    numberOfWinners?: number | null;
    description?: string | null;
    postCompletionMessage?: string | null;
    spoilImages?: boolean | null;
    attachments: Attachment[] | null;
};

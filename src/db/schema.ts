import {
    check,
    integer,
    primaryKey,
    sqliteTable,
    text,
} from 'drizzle-orm/sqlite-core';
import { sql } from 'drizzle-orm';

export const GIVEAWAY_STATUSES = [
    'pending',
    'active',
    'ending',
    'completed',
] as const;

export type GiveawayStatus = (typeof GIVEAWAY_STATUSES)[number];

export const triggers = sqliteTable('triggers', {
    name: text().primaryKey(),
    description: text().notNull(),
});

export const triggerSubscribers = sqliteTable(
    'trigger_subscribers',
    {
        triggerName: text('trigger_name')
            .notNull()
            .references(() => triggers.name, {
                onDelete: 'cascade',
                onUpdate: 'cascade',
            }),
        userId: text('user_id').notNull(),
    },
    (t) => [primaryKey({ columns: [t.triggerName, t.userId] })],
);

export const pseudonyms = sqliteTable('pseudonyms', {
    userId: text('user_id').primaryKey(),
    pseudonym: text().unique().notNull(),
});

export const keyValue = sqliteTable('key-value', {
    key: text().primaryKey(),
    value: text().notNull(),
});

export const giveaways = sqliteTable(
    'giveaways',
    {
        uuid: text().primaryKey(),
        title: text().notNull(),
        duration: integer().notNull(),
        numberOfWinners: integer('number_of_winners').notNull(),
        description: text(),
        imageUrls: text(),
        postCompletionMessage: text('post_completion_message'),
        status: text().$type<GiveawayStatus>().notNull().default('pending'),
        creatorId: text().notNull(),
        pingRoleId: text(),
        creationTime: integer().notNull(),
        startTime: integer(),
        endTime: integer(),
        announcementMessageId: text(),
        announcementMessageUrl: text(),
        winnersMessageId: text(),
        fullyCompletedTime: integer(),
        winnersPickedTime: integer(),
        rerolled: integer({ mode: 'boolean' }).notNull().default(false),
        spoilImages: integer({ mode: 'boolean' }).notNull().default(false),
    },
    (table) => [
        check(
            'valid_giveaway_status',
            sql`${table.status} IN (${sql.raw(GIVEAWAY_STATUSES.map((status) => `'${status}'`).join(', '))})`,
        ),
        check(
            'started_requires_announcement_start_time_end_time',
            sql`${table.status} NOT IN ('active', 'ending', 'completed') OR (${table.announcementMessageId} IS NOT NULL AND ${table.announcementMessageUrl} IS NOT NULL AND ${table.startTime} IS NOT NULL AND ${table.endTime} IS NOT NULL)`,
        ),
        check(
            'ending_requires_winners_and_time',
            sql`${table.status} <> 'ending' OR (${table.winnersMessageId} IS NOT NULL AND ${table.winnersPickedTime} IS NOT NULL)`,
        ),
        check(
            'completed_requires_time',
            sql`${table.status} <> 'completed' OR ${table.fullyCompletedTime} IS NOT NULL`,
        ),
        check(
            'title_description_images_must_not_be_empty',
            sql`trim(${table.title}) <> '' AND trim(${table.description}) <> '' AND trim(${table.imageUrls}) <> ''`,
        ),
    ],
);

export const giveawayParticipants = sqliteTable(
    'giveaway_participants',
    {
        giveawayId: text('giveaway_id')
            .notNull()
            .references(() => giveaways.uuid, {
                onDelete: 'cascade',
                onUpdate: 'cascade',
            }),
        userId: text('user_id').notNull(),
        won: integer({ mode: 'boolean' }).default(false).notNull(),
        wonPreviously: integer({ mode: 'boolean' }).default(false).notNull(),
        claimed: integer({ mode: 'boolean' }).default(false).notNull(),
    },
    (table) => [
        check(
            'cannot_claim_without_win',
            sql`${table.claimed} = false OR ${table.won} = true`,
        ),
        check(
            'won_previously_must_be_true_if_won_is',
            sql`${table.won} = false OR ${table.wonPreviously} = true`,
        ),
    ],
);

export const giveawayPingRoles = sqliteTable('giveaway_ping_roles', {
    roleId: text().primaryKey(),
    alias: text(),
});

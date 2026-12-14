import type { Guild } from 'discord.js';

// moved to own module because of circular dependency
export let guild: Guild;

export function setGuild(g: Guild) {
    guild = g;
}

/**
 * Writes workers/room/migrations/0016_bot_teams.sql from workers/room/botTeams.ts.
 * Run from web/: npx vite-node scripts/gen-bot-teams.ts
 */
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { botTeamsSql } from '../workers/room/botTeams';

const out = fileURLToPath(new URL('../workers/room/migrations/0016_bot_teams.sql', import.meta.url));
writeFileSync(out, botTeamsSql().replace(/\n/g, '\r\n'));
console.log(`wrote ${out}`);

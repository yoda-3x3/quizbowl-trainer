/**
 * Writes workers/room/migrations/0020_bot_practice_backfill.sql from workers/room/botPractice.ts.
 * Run from web/: npx vite-node scripts/gen-bot-practice.ts
 */
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { botPracticeBackfillSql } from '../workers/room/botPractice';

const out = fileURLToPath(new URL('../workers/room/migrations/0020_bot_practice_backfill.sql', import.meta.url));
writeFileSync(out, botPracticeBackfillSql().replace(/\n/g, '\r\n'));
console.log(`wrote ${out}`);

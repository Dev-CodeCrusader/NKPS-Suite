#!/usr/bin/env node
/**
 * Static CI check: verifies every table created in supabase/migrations/*.sql
 * has `ALTER TABLE <schema>.<table> ENABLE ROW LEVEL SECURITY;`.
 */
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';

const migrationsDir = path.resolve(process.cwd(), 'supabase/migrations');
const files = fs
  .readdirSync(migrationsDir)
  .filter((f) => f.endsWith('.sql'))
  .sort();

const createdTables = new Set();
const rlsEnabledTables = new Set();

const createRe = /CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?([a-z0-9_]+\.[a-z0-9_]+)/gi;
const rlsRe = /ALTER\s+TABLE\s+([a-z0-9_]+\.[a-z0-9_]+)\s+ENABLE\s+ROW\s+LEVEL\s+SECURITY/gi;

for (const file of files) {
  const sql = fs.readFileSync(path.join(migrationsDir, file), 'utf8');
  for (const match of sql.matchAll(createRe)) {
    createdTables.add(match[1].toLowerCase());
  }
  for (const match of sql.matchAll(rlsRe)) {
    rlsEnabledTables.add(match[1].toLowerCase());
  }
}

const missing = Array.from(createdTables).filter((t) => !rlsEnabledTables.has(t));
if (missing.length > 0) {
  console.error(`ERROR: Tables missing ENABLE ROW LEVEL SECURITY:\n  - ${missing.join('\n  - ')}`);
  process.exit(1);
}

console.log(`RLS static check passed (${createdTables.size} tables verified).`);

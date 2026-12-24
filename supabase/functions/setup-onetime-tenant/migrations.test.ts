import { it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { migrationFiles } from '../../migrations/testdb';
import { MIGRATIONS } from './migrations';

it('the bundle holds exactly the migrations in supabase/migrations', () => {
  const lf = (s: string) => s.replace(/\r/g, '');
  const sql = (name: string) => lf(readFileSync(new URL(`../../migrations/${name}`, import.meta.url), 'utf8'));
  const files = migrationFiles();
  const bundled = new Map(MIGRATIONS.map(m => [m.name, lf(m.sql)]));
  const stale = files.filter(f => bundled.get(f) !== sql(f));
  const hint = `Out of date (${stale.join(', ') || 'names or order'}). Run: node scripts/bundle-migrations.mjs, then redeploy setup-onetime-tenant.`;
  expect(stale, hint).toEqual([]);
  expect(MIGRATIONS.map(m => m.name), hint).toEqual(files);
});

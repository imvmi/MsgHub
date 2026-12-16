import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { applyMigrations, ensureSchema } from '../../worker/migrate';
import { migrations } from '../../worker/migrations.generated';

const applied = async () =>
  (
    await env.DB.prepare('SELECT name FROM d1_migrations ORDER BY id').all<{ name: string }>()
  ).results.map((r) => r.name);

describe('automatic schema migrations', () => {
  it('bundles the same migrations Wrangler applies', () => {
    expect(migrations.map((m) => m.name)).toEqual(env.TEST_MIGRATIONS.map((m) => m.name));
    migrations.forEach((m, i) =>
      expect(m.queries.length).toBe(env.TEST_MIGRATIONS[i]!.queries.length),
    );
  });
  it('skips migrations already recorded by wrangler d1 migrations apply', async () => {
    await ensureSchema(env.DB);
    expect(await applied()).toEqual(migrations.map((m) => m.name));
  });
  it('creates the schema on an empty database and records it', async () => {
    const tables = (
      await env.DB.prepare(
        "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%'",
      ).all<{ name: string }>()
    ).results.map((r) => r.name);
    await env.DB.batch(
      ['PRAGMA defer_foreign_keys=ON', ...tables.map((name) => `DROP TABLE "${name}"`)].map((sql) =>
        env.DB.prepare(sql),
      ),
    );
    await applyMigrations(env.DB);
    expect(await applied()).toEqual(migrations.map((m) => m.name));
    expect(await env.DB.prepare("SELECT role FROM users WHERE id='owner'").first('role')).toBe(
      'owner',
    );
  });
});

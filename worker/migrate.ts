import { migrations } from './migrations.generated';

// Uses the same bookkeeping table as `wrangler d1 migrations apply`, so both ways can be mixed.
const TABLE =
  'CREATE TABLE IF NOT EXISTS d1_migrations(id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE, applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL)';
let ready: Promise<void> | null = null;

export async function applyMigrations(db: D1Database): Promise<void> {
  await db.prepare(TABLE).run();
  const rows = await db.prepare('SELECT name FROM d1_migrations').all<{ name: string }>();
  const applied = new Set(rows.results.map((row) => row.name));
  for (const migration of migrations) {
    if (applied.has(migration.name)) continue;
    try {
      // One batch is one transaction: the schema change and its record succeed or fail together.
      await db.batch([
        ...migration.queries.map((query) => db.prepare(query)),
        db.prepare('INSERT INTO d1_migrations(name) VALUES(?)').bind(migration.name),
      ]);
    } catch (error) {
      // Another isolate may have applied the same migration concurrently.
      const done = await db
        .prepare('SELECT 1 FROM d1_migrations WHERE name=?')
        .bind(migration.name)
        .first();
      if (!done) throw error;
    }
  }
}

/** Creates or upgrades the D1 schema once per isolate. */
export function ensureSchema(db: D1Database): Promise<void> {
  ready ??= applyMigrations(db).catch((error) => {
    ready = null;
    console.error(JSON.stringify({ event: 'migration_error', message: String(error) }));
    throw error;
  });
  return ready;
}

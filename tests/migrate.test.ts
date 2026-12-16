import {env} from 'cloudflare:workers';
import {describe,expect,it} from 'vitest';
import {applyMigrations,ensureSchema} from '../src/migrate';
import {migrations} from '../src/migrations.generated';

const applied=async()=>(await env.DB.prepare('SELECT name FROM d1_migrations ORDER BY id').all<{name:string}>()).results.map(r=>r.name);

describe('automatic schema migrations',()=>{
  it('bundles the same migrations Wrangler applies',()=>{
    expect(migrations.map(m=>m.name)).toEqual(env.TEST_MIGRATIONS.map(m=>m.name));
    migrations.forEach((m,i)=>expect(m.queries.length).toBe(env.TEST_MIGRATIONS[i]!.queries.length));
  });
  it('skips migrations already recorded by wrangler d1 migrations apply',async()=>{
    await ensureSchema(env.DB);
    expect(await applied()).toEqual(migrations.map(m=>m.name));
  });
  it('applies a pending migration and records it',async()=>{
    await env.DB.batch([env.DB.prepare("DELETE FROM d1_migrations WHERE name='0008_login_challenges.sql'"),env.DB.prepare('DROP TABLE login_challenges')]);
    await applyMigrations(env.DB);
    expect(await applied()).toEqual(migrations.map(m=>m.name));
    expect(await env.DB.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='login_challenges'").first()).not.toBeNull();
  });
});

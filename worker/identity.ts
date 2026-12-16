import { ApiError } from './errors';
import type { AppEnv } from './types';

export interface UserRow {
  id: string;
  username: string;
  display_name: string;
  password_hash: string | null;
  role: 'owner' | 'admin' | 'user';
  enabled: number;
  auth_version: number;
  push_token_hash: string | null;
  push_auth_required: number;
  created_at: number;
  updated_at: number;
}
export type Actor = Pick<UserRow, 'id' | 'username' | 'display_name' | 'role' | 'auth_version'>;
export const ownerId = (env: AppEnv) => env.ACTOR?.id ?? 'owner';
/** Super administrator username from the ADMIN_USERNAME text variable; empty when unset or invalid. */
export function adminUsername(env: AppEnv): string {
  const name = env.ADMIN_USERNAME?.trim() ?? '';
  return /^[A-Za-z0-9_-]{1,32}$/.test(name) ? name : '';
}
/** The current user's default channel (settings page); `none` when not configured. */
export async function defaultChannel(env: AppEnv): Promise<string> {
  const row = await env.DB.prepare('SELECT default_channel FROM user_settings WHERE user_id=?')
    .bind(ownerId(env))
    .first<{ default_channel: string }>();
  return row?.default_channel || 'none';
}
export function asActor(env: AppEnv, row: UserRow): Actor {
  return {
    id: row.id,
    username: row.id === 'owner' ? adminUsername(env) : row.username,
    display_name: row.display_name,
    role: row.role,
    auth_version: row.auth_version,
  };
}
export async function activeUser(env: AppEnv, id: string): Promise<UserRow> {
  const row = await env.DB.prepare('SELECT * FROM users WHERE id=? AND enabled=1')
    .bind(id)
    .first<UserRow>();
  if (!row) throw new ApiError('用户不存在或已禁用', 403);
  return row;
}
export async function userByName(env: AppEnv, username: string): Promise<UserRow | null> {
  const admin = adminUsername(env);
  return admin && username === admin
    ? env.DB.prepare('SELECT * FROM users WHERE id=?').bind('owner').first<UserRow>()
    : env.DB.prepare("SELECT * FROM users WHERE username=? AND id<>'owner'")
        .bind(username)
        .first<UserRow>();
}
export async function ownMessage(env: AppEnv, id: string) {
  const row = await env.DB.prepare('SELECT id FROM messages WHERE id=? AND owner_id=?')
    .bind(id, ownerId(env))
    .first();
  if (!row) throw new ApiError('消息不存在', 404);
}
export async function ownWebhook(env: AppEnv, id: string) {
  const row = await env.DB.prepare('SELECT id FROM webhooks WHERE id=? AND owner_id=?')
    .bind(id, ownerId(env))
    .first();
  if (!row) throw new ApiError('Webhook 不存在', 404);
}

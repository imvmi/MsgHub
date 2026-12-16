import { DurableObject } from 'cloudflare:workers';
import type { AppEnv, PushPayload } from './types';
import { hashToken } from './security';
interface Attachment {
  owner: string;
  channel: string;
  fingerprint: string;
  version: number;
  expires: number;
}
export class ClientHub extends DurableObject<AppEnv> {
  constructor(ctx: DurableObjectState, env: AppEnv) {
    super(ctx, env);
    ctx.storage.sql.exec(
      'CREATE TABLE IF NOT EXISTS delivered(id TEXT PRIMARY KEY,sent_at INTEGER NOT NULL)',
    );
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
  }
  async fetch(request: Request): Promise<Response> {
    if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket')
      return new Response('WebSocket required', { status: 426 });
    // Only the authenticated Worker route can reach this binding.
    const attachment: Attachment = JSON.parse(request.headers.get('X-Client-Identity') || 'null');
    if (!attachment || !(await this.valid(attachment)))
      return new Response('Connection expired', { status: 403 });
    for (const old of this.ctx.getWebSockets()) {
      try {
        old.send(
          JSON.stringify({
            title: '星驿',
            description: '其他客户端已连接服务器，本客户端已被挤下线！',
          }),
        );
        old.close(4001, 'Replaced by another client');
      } catch {
        /* Already disconnected. */
      }
    }
    const { 0: client, 1: server } = new WebSocketPair();
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment(attachment);
    await this.ctx.storage.setAlarm(attachment.expires);
    server.send(JSON.stringify({ title: '星驿', description: '客户端连接成功！' }));
    return new Response(null, { status: 101, webSocket: client });
  }
  private async valid(a: Attachment) {
    if (a.expires <= Date.now()) return false;
    const row = await this.env.DB.prepare(
      `SELECT u.auth_version,c.config_json FROM channels c JOIN users u ON u.id=c.owner_id
      WHERE c.owner_id=? AND c.name=? AND c.type='client' AND c.enabled=1 AND u.enabled=1`,
    )
      .bind(a.owner, a.channel)
      .first<{ auth_version: number; config_json: string }>();
    return (
      !!row &&
      row.auth_version === a.version &&
      (await hashToken(row.config_json)) === a.fingerprint
    );
  }
  async publish(message: PushPayload, id: string, messageId?: string): Promise<boolean> {
    if (this.ctx.storage.sql.exec('SELECT id FROM delivered WHERE id=?', id).toArray().length)
      return true;
    for (const socket of this.ctx.getWebSockets()) {
      const attachment = socket.deserializeAttachment() as Attachment;
      if (!(await this.valid(attachment))) {
        socket.close(4003, 'Authorization expired');
        continue;
      }
      // Guard close/replacement while awaiting D1. Only the currently open socket receives data.
      if (socket.readyState !== WebSocket.OPEN) continue;
      if (this.ctx.storage.sql.exec('SELECT id FROM delivered WHERE id=?', id).toArray().length)
        return true;
      try {
        socket.send(
          JSON.stringify({
            ...message,
            id: messageId || id,
            uuid: messageId || id,
            delivery_id: id,
            channel: attachment.channel,
            timestamp: Math.floor(Date.now() / 1000),
          }),
        );
      } catch {
        continue;
      }
      // No await between deduplication, send and record: concurrent duplicate RPCs serialize here.
      this.ctx.storage.sql.exec(
        'INSERT OR IGNORE INTO delivered(id,sent_at) VALUES(?,?)',
        id,
        Date.now(),
      );
      this.ctx.storage.sql.exec('DELETE FROM delivered WHERE sent_at<?', Date.now() - 86400000);
      return true;
    }
    return false;
  }
  async webSocketMessage(socket: WebSocket, message: string | ArrayBuffer) {
    if (typeof message !== 'string' || new TextEncoder().encode(message).byteLength > 512) {
      socket.close(1009, 'Message too large');
      return;
    }
    if (!(await this.valid(socket.deserializeAttachment() as Attachment)))
      socket.close(4003, 'Authorization expired');
    // This is a receive-only channel. Text ping/pong is handled without waking the object.
  }
  webSocketClose(socket: WebSocket, code: number) {
    socket.close(code === 1005 ? 1000 : code);
  }
  webSocketError(socket: WebSocket) {
    socket.close(1011, 'Connection error');
  }
  async alarm() {
    for (const socket of this.ctx.getWebSockets())
      if (!(await this.valid(socket.deserializeAttachment() as Attachment)))
        socket.close(4003, 'Authorization expired');
    this.ctx.storage.sql.exec('DELETE FROM delivered WHERE sent_at<?', Date.now() - 86400000);
  }
}

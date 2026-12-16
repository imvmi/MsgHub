import { Hono } from 'hono';
import { authenticate } from './auth';
import { consumeQueue, recoverOutbox } from './delivery';
import { ApiError } from './errors';
import { maintenance } from './maintenance';
import { ensureSchema } from './migrate';
import { channelRoutes } from './routes/channels';
import { messageRoutes } from './routes/messages';
import { publicRoutes } from './routes/public';
import { settingsRoutes } from './routes/settings';
import { userRoutes } from './routes/users';
import { webhookRoutes } from './routes/webhooks';
import type { AppEnv, QueueJob } from './types';
export { ClientHub } from './client-hub';

const app = new Hono<{ Bindings: AppEnv }>();

app.use('*', async (c, next) => {
  c.header('Cache-Control', 'no-store');
  c.header('X-Content-Type-Options', 'nosniff');
  await ensureSchema(c.env.DB);
  await next();
});

app.route('/', publicRoutes);

// Management endpoints accept the administrator bearer token or a valid session.
app.use('/api/*', async (c, next) => {
  c.env = { ...c.env, ACTOR: await authenticate(c.env, c.req.raw) };
  await next();
});

app.route('/api', channelRoutes);
app.route('/api', messageRoutes);
app.route('/api', webhookRoutes);
app.route('/api', settingsRoutes);
app.route('/api/user', userRoutes);

app.get('*', (c) => {
  const path = new URL(c.req.url).pathname;
  if (path.startsWith('/api/') || path.startsWith('/push/') || path.startsWith('/webhook/'))
    return c.json({ success: false, message: '接口不存在' }, 404);
  return c.env.ASSETS.fetch(c.req.raw);
});
app.notFound((c) => c.json({ success: false, message: '接口不存在' }, 404));
app.onError((error, c) => {
  if (error instanceof ApiError)
    return c.json({ success: false, message: error.message }, error.status);
  console.error(JSON.stringify({ event: 'request_error', errorType: error.name }));
  return c.json({ success: false, message: '服务暂时不可用' }, 503);
});

export default {
  fetch: app.fetch,
  async queue(batch, env) {
    await ensureSchema(env.DB);
    await consumeQueue(batch, env);
  },
  async scheduled(_controller, env) {
    await ensureSchema(env.DB);
    await recoverOutbox(env);
    await maintenance(env);
  },
} satisfies ExportedHandler<AppEnv, QueueJob>;

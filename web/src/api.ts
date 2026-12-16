export class ApiError extends Error {
  constructor(
    message: string,
    public status: number,
  ) {
    super(message);
  }
}
export interface Result<T> {
  success: boolean;
  data: T;
  message?: string;
  uuid?: string;
  total?: number;
  status?: number;
  queued?: boolean;
}
export async function api<T = unknown>(
  path: string,
  method = 'GET',
  body?: unknown,
  key?: string,
): Promise<Result<T>> {
  const response = await fetch(`/api${path}`, {
    method,
    credentials: 'same-origin',
    headers: {
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      ...(key ? { 'Idempotency-Key': key } : {}),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  let result: Result<T>;
  try {
    result = await response.json();
  } catch {
    throw new ApiError('服务器返回了无效响应', response.status);
  }
  // A synchronous delivery can fail after the message was saved; open its detail view.
  if (!response.ok || (!result.success && !(path === '/send' && result.uuid))) {
    if (response.status === 401 && path !== '/session')
      window.dispatchEvent(new Event('session-expired'));
    throw new ApiError(result.message || '操作失败，请重试', response.status);
  }
  return result;
}
export interface Channel {
  name: string;
  type: string;
  enabled: number | boolean;
  has_token?: boolean;
  has_url?: boolean;
  has_secret?: boolean;
  config?: Record<string, unknown>;
}
export interface MessageSummary {
  id: string;
  title: string;
  channel: string;
  status: number;
  async: number;
  created_at: number;
}
export interface MessageDetail extends MessageSummary {
  payload: { title: string; description: string; content: string; render_mode: string };
  deliveries: {
    id: string;
    channel_name: string;
    target: string;
    status: string;
    attempts: number;
    error: string | null;
  }[];
}
export interface Hook {
  id: string;
  name: string;
  channel: string;
  enabled: number;
  auth_required: number;
  extract_rule: string;
  condition_rule: string;
  construct_rule: string;
}
export const labels: Record<string, string> = {
  none: '仅保存',
  bark: 'Bark',
  discord: 'Discord',
  corp: '企业微信群机器人',
  telegram: 'Telegram',
  ding: '钉钉群机器人',
  lark: '飞书 / Lark',
  custom: '自定义 HTTP',
  group: '群组',
  test: '微信测试号',
  email: '邮件（Resend）',
  lark_app: '飞书应用',
  corp_app: '企业微信应用',
  one_bot: 'OneBot / QQ',
  tencent_alarm: '腾讯云告警',
  client: 'WebSocket 客户端',
};
export const date = (time: number) =>
  new Date(time * 1000).toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });

export interface Account {
  id: string;
  username: string;
  display_name: string;
  role: 'owner' | 'admin' | 'user';
}

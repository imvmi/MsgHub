import {
  channelLabels,
  type ChannelDetail,
  type ChannelSummary,
  type Envelope,
} from '../../shared/api';

export type {
  Account,
  ChannelDetail,
  ChannelSummary,
  ConditionOperator,
  Envelope,
  MessageDetail,
  MessageSummary,
  Payload,
  Profile,
  Settings,
  UserSummary,
  Webhook,
} from '../../shared/api';
/** The console reads channels from both the list and the detail endpoint. */
export type Channel = Pick<ChannelSummary, 'name' | 'type' | 'has_token'> &
  Partial<Omit<ChannelDetail, 'enabled'>> & { enabled: number | boolean };
/** Channel type labels, also used for types the console does not know yet. */
export const labels: Record<string, string> = channelLabels;
export class ApiError extends Error {
  constructor(
    message: string,
    public status: number,
  ) {
    super(message);
  }
}
export async function api<T = unknown>(
  path: string,
  method = 'GET',
  body?: unknown,
  key?: string,
): Promise<Envelope<T>> {
  const response = await fetch(`/api${path}`, {
    method,
    credentials: 'same-origin',
    headers: {
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      ...(key ? { 'Idempotency-Key': key } : {}),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  let result: Envelope<T>;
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
export const date = (time: number) =>
  new Date(time * 1000).toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });

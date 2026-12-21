// Shapes of the JSON API, shared by the Worker (which produces them) and the web console (which reads them).
// Keep this file free of runtime dependencies so both sides can import it.

export const channelTypes = [
  'none',
  'bark',
  'discord',
  'telegram',
  'corp',
  'ding',
  'lark',
  'custom',
  'group',
  'test',
  'email',
  'lark_app',
  'corp_app',
  'one_bot',
  'tencent_alarm',
] as const;
export type ChannelType = (typeof channelTypes)[number];

export const channelLabels: Record<ChannelType, string> = {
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
};

/** Custom HTTP channel: methods, body encodings and their default Content-Type. */
export const customMethods = ['POST', 'PUT', 'PATCH', 'DELETE', 'GET'] as const;
export const customBodyTypes = {
  json: 'application/json',
  form: 'application/x-www-form-urlencoded',
  text: 'text/plain; charset=utf-8',
} as const;
export type CustomBodyType = keyof typeof customBodyTypes;

/**
 * Header values that look like credentials. The console never receives them back; an empty value
 * on save keeps the stored one.
 */
export const isSecretHeader = (name: string) =>
  /auth|token|secret|key|sign|cookie|password|session/i.test(name);

export const conditionOperators = [
  'eq',
  'ne',
  'in',
  'not_in',
  'contains',
  'not_contains',
  'starts_with',
  'ends_with',
  'is_empty',
  'not_empty',
  'gt',
  'gte',
  'lt',
  'lte',
] as const;
export type ConditionOperator = (typeof conditionOperators)[number];

export type RenderMode = 'markdown' | 'raw' | 'code';
export type Role = 'owner' | 'admin' | 'user';
export type DeliveryStatus = 'pending' | 'processing' | 'sent' | 'failed';

/** Every API response is wrapped in this envelope. */
export interface Envelope<T = undefined> {
  success: boolean;
  data: T;
  message?: string;
  uuid?: string;
  total?: number;
  page?: number;
  status?: number;
  queued?: boolean;
}

/** GET /api/channel */
export interface ChannelSummary {
  name: string;
  type: ChannelType;
  enabled: number;
  has_token: boolean;
  created_at: number;
  updated_at: number;
}
/** GET /api/channel?name= (URL, secret and header values are returned so they can be edited; the channel push token too when it was saved in plain text) */
export interface ChannelDetail {
  name: string;
  type: ChannelType;
  enabled: boolean;
  config: Record<string, unknown>;
  url: string;
  secret: string;
  /** Empty when no token is set, or when it was saved before tokens were kept in plain text. */
  token: string;
  has_secret: boolean;
  has_url: boolean;
  has_token: boolean;
}

export interface Payload {
  title: string;
  description: string;
  content: string;
  url: string;
  render_mode: RenderMode;
}
/** GET /api/message */
export interface MessageSummary {
  id: string;
  title: string;
  channel: string;
  status: number;
  async: number;
  created_at: number;
}
/** GET /api/message/:id */
export interface MessageDetail extends Omit<MessageSummary, 'title'> {
  payload: Payload & { to?: string };
  deliveries: {
    id: string;
    channel_name: string;
    target: string;
    status: DeliveryStatus;
    attempts: number;
    error: string | null;
    updated_at: number;
  }[];
}

/** GET /api/webhook */
export interface Webhook {
  id: string;
  name: string;
  channel: string;
  enabled: number;
  auth_required: number;
  extract_rule: string;
  condition_rule: string;
  construct_rule: string;
  created_at: number;
  updated_at: number;
}

/** GET /api/settings */
export interface Settings {
  retention_days: number;
  default_channel: string;
}

export interface Account {
  id: string;
  username: string;
  display_name: string;
  role: Role;
}
/** GET /api/user */
export interface UserSummary extends Account {
  enabled: boolean;
  created_at: number;
  updated_at: number;
}
/** GET /api/user/self */
export interface Profile extends UserSummary {
  has_password: boolean;
  has_push_token: boolean;
  push_auth_required: boolean;
  push_path: string;
}

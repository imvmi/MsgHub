import type { ReactNode } from 'react';
import { labels } from './api';
import { HelpTip } from './ui';

const link = (href: string, text: string) => (
  <a href={href} target="_blank" rel="noreferrer">
    {text} ↗
  </a>
);

// Per-type configuration notes shown from the "?" next to the channel type.
const help: Record<string, ReactNode> = {
  none: <p>只把消息保存到消息中心，不向外部平台发送，适合测试和留档。名称为 none 的渠道已内置。</p>,
  bark: (
    <>
      <p>
        填写 Bark App 中的 Device Key；服务器 URL 留空时使用 https://api.day.app，自建服务器填写其
        HTTPS 地址。
      </p>
    </>
  ),
  discord: (
    <>
      <p>在频道设置 → 整合 → Webhook 中创建并复制 URL。单条消息最多 2000 字符，超长会直接失败。</p>
      <p>
        {link(
          'https://docs.discord.com/developers/resources/webhook#execute-webhook',
          'Discord Webhook 文档',
        )}
      </p>
    </>
  ),
  corp: (
    <p>
      在企业微信群中添加群机器人，复制带 key 的 Webhook URL。正文为 Markdown 时按 Markdown 发送。
    </p>
  ),
  telegram: (
    <>
      <p>
        Bot Token 从 @BotFather 获取；默认 Chat ID 可为用户、群组（通常以 -100
        开头）或频道。机器人需已加入目标群组或频道。单条最多 4096 字符。
      </p>
      <p>{link('https://core.telegram.org/bots/api#sendmessage', 'Telegram Bot API')}</p>
    </>
  ),
  ding: (
    <>
      <p>
        在钉钉群添加自定义机器人并复制 Webhook。安全设置选择“加签”时填写签名密钥（SEC
        开头）；不填则不加签。
      </p>
      <p>
        {link(
          'https://open.dingtalk.com/document/robots/customize-robot-security-settings',
          '钉钉签名说明',
        )}
      </p>
    </>
  ),
  lark: (
    <>
      <p>在飞书 / Lark 群添加自定义机器人并复制 Webhook。开启签名校验时填写签名密钥。</p>
      <p>
        {link(
          'https://open.feishu.cn/document/client-docs/bot-v3/add-custom-bot',
          '飞书自定义机器人',
        )}
      </p>
    </>
  ),
  custom: (
    <>
      <p>
        向你的 HTTPS 地址发送 JSON POST，任意 2xx 视为成功。模板是 JSON 对象或数组，字符串值中的{' '}
        <code>{'{{title}}'}</code>、<code>{'{{description}}'}</code>、<code>{'{{content}}'}</code>、
        <code>{'{{url}}'}</code>、<code>{'{{to}}'}</code>（或 <code>$title</code>{' '}
        等）会被替换；只替换值，不执行代码。
      </p>
      <p>
        出于安全考虑，私有 IP、裸 IP、非 443 端口和带用户名密码的 URL 会被拒绝，也不会跟随重定向。
      </p>
    </>
  ),
  group: (
    <>
      <p>
        把一条消息同时发到多个已创建的渠道，每个成员独立投递，重试只针对失败的成员。最多 10
        个成员，不能嵌套群组。
      </p>
      <pre>{'[\n  {"channel": "phone"},\n  {"channel": "telegram", "to": "-100123456"}\n]'}</pre>
      <p>
        发送时 <code>to</code> 用 <code>|</code> 分隔，个数需与成员数一致。
      </p>
    </>
  ),
  test: (
    <>
      <p>
        在{link('https://mp.weixin.qq.com/debug/cgi-bin/sandbox?t=sandbox/login', '微信测试号后台')}
        获取 AppID 和 AppSecret；接收人扫码关注后，在用户列表复制 OpenID；新增模板后复制模板 ID。
      </p>
      <p>access token 自动获取和刷新。若遇错误码 40164，需要在后台处理 IP 白名单。</p>
    </>
  ),
  email: (
    <>
      <p>
        通过 Resend HTTP API 发送，不支持 SMTP 直连。需要 Resend API Key
        和已验证域名的发件邮箱；默认收件人最多 10 个，用 <code>|</code> 分隔，消息的 <code>to</code>{' '}
        可覆盖。
      </p>
      <p>标题作为邮件主题；Markdown 会转换为清洗过的 HTML，并附带纯文本版本。</p>
      <p>{link('https://resend.com/docs/api-reference/emails/send-email', 'Resend 发送接口')}</p>
    </>
  ),
  lark_app: (
    <>
      <p>
        使用飞书自建应用：开启机器人能力和发送消息权限，并发布到租户；发群消息时机器人需在群内。
      </p>
      <p>
        接收人格式为 <code>类型:值</code>，类型可为
        open_id、user_id、union_id、email、chat_id。国际版 API 地址填 https://open.larksuite.com。
      </p>
      <p>
        {link(
          'https://open.feishu.cn/document/server-docs/authentication-management/access-token/tenant_access_token_internal',
          '飞书应用令牌',
        )}
      </p>
    </>
  ),
  corp_app: (
    <>
      <p>
        第一项填 <code>CorpID|AgentID</code>；接收人为 UserID，多个用 <code>|</code> 分隔，或{' '}
        <code>@all</code>，须在应用可见范围内。
      </p>
      <ul>
        <li>企业微信应用：Markdown 正文发 Markdown，其他发文本。</li>
        <li>微信插件：发送链接卡片，消息必须带 URL。</li>
      </ul>
      <p>
        如果应用设置了可信 IP，可填写你自己控制的固定出口代理根地址；代理会收到应用 Secret 和
        token。部分接收人失败时不会自动重发，以免重复打扰已收到的人。
      </p>
      <p>{link('https://developer.work.weixin.qq.com/document/path/90236', '企业微信应用消息')}</p>
    </>
  ),
  one_bot: (
    <>
      <p>
        连接你已运行的 OneBot 11 HTTP 服务（填写 HTTPS 根地址，系统追加 /send_msg），Access Token
        通过 Bearer 发送。接收人写 <code>user_123</code> 或 <code>group_123</code>，纯数字按 QQ
        号处理。
      </p>
      <p>默认把 CQ 码当作普通文本；勾选“解析 CQ 码”后才生效。QQ 登录和风控由外部服务负责。</p>
      <p>
        {link(
          'https://github.com/botuniverse/onebot-11/blob/master/api/public.md',
          'OneBot 11 API',
        )}
      </p>
    </>
  ),
  tencent_alarm: (
    <>
      <p>
        SecretId / SecretKey 为 CAM 密钥，另填告警策略 ID 和完整地域名（如
        ap-guangzhou）。发送描述，为空时发送正文，最多 1024 字节；接收人由告警策略决定，消息的{' '}
        <code>to</code> 不生效。
      </p>
      <p>使用 API 3.0 的 SendCustomAlarmMsg。接口权限、通知配额和费用以你的腾讯云账号为准。</p>
    </>
  ),
  client: (
    <>
      <p>
        让自己的程序通过 WebSocket 接收消息。连接地址见下方，用{' '}
        <code>Authorization: Bearer 连接密钥</code> 鉴权，也兼容 <code>?secret=</code>{' '}
        查询参数（会出现在日志中，不推荐）。连接密钥只用于接收，和推送 Token 不同。
      </p>
      <p>
        收到的 JSON 含
        title、description、content、url、to、render_mode、channel、timestamp、uuid、delivery_id。每个渠道同时只保留一个连接；支持
        ping/pong，连接最长 8 小时，断开后需重连。
      </p>
      <p>
        客户端不在线时同步发送记为失败，异步发送最多尝试 4
        次；没有已读回执，离线期间的消息不会自动补发。仓库中的 <code>scripts/client.mjs</code>{' '}
        是一个示例客户端。
      </p>
    </>
  ),
};

export function ChannelHelp({ type }: { type: string }) {
  return (
    <HelpTip label={`查看${labels[type] || type}配置说明`}>
      <strong>{labels[type] || type}</strong>
      {help[type]}
    </HelpTip>
  );
}

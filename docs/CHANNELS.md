# 渠道覆盖与配置

对照原项目提交 `fbbfa58da1b65fc5d92fae083e06bec1701f8df3` 的 `model/channel.go` 和 `channel/main.go`，Workers 版本覆盖全部 16 个渠道类型。配置位于“推送渠道 → 添加渠道”，所有配置与凭据按用户隔离。

| 类型 | 原项目用途 | Workers 实现 |
|---|---|---|
| none | 仅保存 | D1 保存 |
| bark | Bark | HTTPS 推送 |
| discord | Discord | Webhook |
| telegram | Telegram | Bot API |
| corp | 企业微信群机器人 | Webhook |
| ding | 钉钉群机器人 | Webhook / HMAC 签名 |
| lark | 飞书群机器人 | 飞书 / Lark Webhook |
| custom | 自定义请求 | JSON 模板 HTTPS POST |
| group | 渠道群组 | 独立子投递与失败重试 |
| test | 微信测试号 | 模板消息 / 明文令牌缓存 |
| email | 邮件 | Resend HTTP API / Markdown HTML 与纯文本 |
| lark_app | 飞书应用 | 自建应用 tenant_access_token / 消息 API |
| corp_app | 企业微信应用 | 应用 token / 文本、Markdown、插件链接卡片 |
| one_bot | QQ / OneBot | OneBot 11 HTTP API |
| tencent_alarm | 腾讯云自定义告警 | API 3.0 / TC3-HMAC-SHA256 |
| client | WebSocket 客户端 | 每用户每渠道一个 Durable Object / 可休眠连接 |

## 邮件 email

配置 `secret`（Resend API Key）、`from`（单个已验证域名的发件邮箱）、`account_id`（默认收件邮箱，最多 10 个，用 `|` 分隔）。发送消息的 `to` 可覆盖默认收件人；渠道凭据由所属用户提供。

```json
{"type":"email","config":{"secret":"<RESEND_API_KEY>","from":"notify@example.com","account_id":"you@example.com"}}
```

标题用作邮件主题，描述和正文合并发送，Markdown 转为经过 HTMLRewriter 白名单清洗的 HTML；禁用脚本、样式、表单及外部图片，同时保留纯文本版本。Resend 返回邮件 ID 表示接收请求，不代表邮箱最终投递。以 delivery ID 作为供应商幂等键。

与 Go 版区别：使用 HTTP API，**没有实现 SMTP 账号直连**。无需在 Worker 上维持 SMTP 连接；必须准备 Resend 账号、API Key 和已验证发件域名。费用、发送权限和额度由邮件服务决定。

## 飞书应用 lark_app

```json
{"type":"lark_app","config":{"app_id":"cli_xxx","secret":"<APP_SECRET>","account_id":"open_id:ou_xxx"}}
```

接收人格式为 `open_id:值`、`user_id:值`、`union_id:值`、`email:邮箱` 或 `chat_id:值`。`to` 可覆盖默认接收人。应用须开启机器人、发送消息权限并发布到相应租户；群消息需要机器人在群内。

`url` 默认 `https://open.feishu.cn`，国际版可设 `https://open.larksuite.com`。正文为 Markdown 时发送交互卡片，raw/纯描述发送文本。自动获取 tenant_access_token、明文缓存有效期、协调并发刷新；明确的无效令牌响应只刷新重发一次，失败重试使用同一供应商 uuid。

## 企业微信应用 corp_app

```json
{"type":"corp_app","config":{"app_id":"wwCorpID|1000002","secret":"<AGENT_SECRET>","account_id":"user1|user2","other":"app"}}
```

`app_id` 是 `CorpID|AgentID`，与原项目格式相同。`account_id`/`to` 为 UserID，多个用 `|` 分隔，支持 `@all`。接收人须处于应用可见范围。

- `other: app`：正文 Markdown 发 Markdown，其他情况发文本。
- `other: plugin`：发送微信插件链接卡片，消息必须提供 `url`；描述显示在卡片中，正文应由链接页面承载。

`url` 默认 `https://qyapi.weixin.qq.com`，可以填写自己控制的 HTTPS 固定出口代理根地址，系统追加 `/cgi-bin/gettoken` 和 `/cgi-bin/message/send`。代理必须保留路径、查询参数、HTTP 方法及 JSON；**它会收到应用 Secret 和 token**。本项目不替用户创建代理或提供固定出口 IP。可信 IP 限制、账号授权和应用可见范围需要在企业微信后台配置。

访问令牌明文缓存并在明确过期时刷新一次。部分接收人失败记录为失败，不自动重发，以避免重复通知已成功接收的人。

## OneBot / QQ one_bot

```json
{"type":"one_bot","config":{"url":"https://bot.example.com","secret":"<ACCESS_TOKEN>","account_id":"group_123456","allow_cq":false}}
```

连接已运行的 OneBot 11 HTTP 服务，系统追加 `/send_msg`，通过 Bearer 传递 Access Token。默认目标或 `to` 支持 `user_123`、`group_123`，仅数字按用户 QQ 号处理。

默认 `auto_escape: true`，消息中 CQ 码按字面文本处理；开启 `allow_cq` 后才解析 CQ 码。只把 `status: ok` 且 `retcode: 0` 视为已完成，异步确认不等于消息已送达。QQ 登录、机器人进程、风控处理仍由外部 OneBot 服务负责，Worker 不运行 QQ 客户端。

## 腾讯云告警 tencent_alarm

```json
{"type":"tencent_alarm","config":{"app_id":"<SECRET_ID>","secret":"<SECRET_KEY>","account_id":"policy-xxx","other":"ap-guangzhou"}}
```

`app_id`/`secret` 是 CAM SecretId/SecretKey，`account_id` 为告警策略 ID，`other` 为完整地域名。发送 description，若为空则使用 content，本实现限制为 1024 字节。接收人由腾讯云告警策略决定，消息 `to` 不覆盖告警策略。

采用 API 3.0 的 `SendCustomAlarmMsg`、版本 `2018-07-24`，固定 `Module: monitor`，使用 TC3-HMAC-SHA256 签名。**没有沿用原项目已下线的 API 2.0**。接口授权、策略通知配置、通知配额和费用取决于腾讯云账号；当前公开中国站文档入口会跳转到 API 概览，而官方国际版 SDK 仍列有该接口，因此必须使用实际账号确认可用性，不承诺免费短信。

## WebSocket 客户端 client

```json
{"type":"client","config":{"secret":"<至少32字符的客户端连接密钥>"}}
```

连接地址与旧项目一致：

```text
wss://你的域名/api/register_client/用户名?channel=渠道名
Authorization: Bearer <客户端连接密钥>
```

兼容 `?secret=连接密钥` 的旧客户端；支持请求头的客户端应优先使用 Bearer，避免 URL 日志记录密钥。此连接密钥与个人/渠道推送 Token 独立：连接密钥接收，推送 Token 发送。渠道名需 URL 编码。

每个用户和渠道独立，一个渠道一个在线连接，新连接通知并替换旧连接。使用 Durable Objects WebSocket Hibernation，支持 WebSocket 协议 ping/pong，以及文本 `ping` → `pong`。客户端可以定时发送 ping 并在断开后重连；连接最长 8 小时。账号禁用/角色或密码变更、渠道禁用/删除/编辑会在下次投递时阻止旧连接读取，并关闭连接。

收到的 JSON 包含 `title`、`description`、`content`、`url`、`to`、`render_mode`、`channel`、`timestamp`，另有 `uuid`（消息 UUID）及 `delivery_id`（子投递 ID）。旧 Go 数字 ID 已替换为 UUID，不提供旧版 HTMLContent/公开分享自动生成行为。

客户端未连接时同步发送记录失败；异步发送按现有队列策略最多尝试 4 次。服务端投递去重保留 24 小时；成功表示已写入 WebSocket，**没有客户端已读 ACK，不保证离线永久保存后自动重放或恰好一次收取**。消息仍可在工作台查看或显式重发。

本地演示客户端（连接密钥从文件读取，不进入命令行参数）：

```sh
node scripts/client.mjs https://你的域名 用户名 渠道名 /绝对路径/client-secret.txt
```

## 验证边界

新增协议、签名、配置校验、令牌缓存/刷新、失败分类、HTML 清洗、WebSocket 鉴权/重连/隔离均有 Workers 运行时测试。浏览器覆盖全部六类的新增、编辑保留凭据和删除。

测试使用模拟上游响应，不调用真实第三方服务。邮件收信、飞书/企业微信权限与可信 IP、OneBot 登录状态、腾讯云账号能力需要用真实凭据自行确认；欢迎反馈联调结果。

## 协议参考

- [原项目渠道分发](https://github.com/songquanpeng/message-pusher/blob/fbbfa58da1b65fc5d92fae083e06bec1701f8df3/channel/main.go)
- [Resend 发送接口](https://resend.com/docs/api-reference/emails/send-email)
- [飞书应用令牌](https://open.feishu.cn/document/server-docs/authentication-management/access-token/tenant_access_token_internal)
- [企业微信应用消息](https://developer.work.weixin.qq.com/document/path/90236)
- [OneBot 11 API](https://github.com/botuniverse/onebot-11/blob/master/api/public.md)
- [腾讯云 API 迁移说明](https://cloud.tencent.com/document/product/248/81039)
- [腾讯云官方国际版 SDK](https://github.com/TencentCloud/tencentcloud-sdk-php-intl-en/blob/master/src/TencentCloud/Monitor/V20180724/MonitorClient.php)
- [Durable Objects WebSocket Hibernation](https://developers.cloudflare.com/durable-objects/best-practices/websockets/)

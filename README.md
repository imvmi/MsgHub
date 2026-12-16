# 星驿 MsgHub

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/imvmi/MsgHub)

星驿（英文名 MsgHub）是运行在 Cloudflare Workers 上的多用户消息推送服务，兼容 [message-pusher](https://github.com/songquanpeng/message-pusher) 的推送 API 和渠道类型。
技术栈：TypeScript、Hono、React、Workers Static Assets、D1、Queues、Durable Objects。

## 功能

- 支持 `none`、`bark`、`discord`、`corp`、`telegram`、`ding`、`lark`、`custom`、`group`、`test`（微信测试号）、`email`、`lark_app`、`corp_app`、`one_bot`、`tencent_alarm` 和 `client`，覆盖原项目全部 16 类渠道。添加渠道时点击渠道类型旁的「?」可查看该渠道的配置说明。
- 网页工作台：多用户与角色、渠道管理、消息搜索/筛选、失败项重发、Markdown 详情、限时分享、保留周期。
- 入站 Webhook：字段提取、可视化条件规则、列表循环模板，支持 POST JSON 和 GET 查询参数。
- 同步/异步发送、Queue 重试与 Cron 补偿、请求幂等、基础限流；超级管理员使用密码 + TOTP 两步登录。

各渠道通过 Workers 运行时和模拟上游响应测试。暂未实现：GitHub OAuth、Turnstile 和完整 GJSON 表达式。

## 部署

需要 Cloudflare 账号，使用 Workers、D1、Queues 和 Durable Objects（Workers 免费计划即可使用这些功能，具体额度以 Cloudflare 为准）。部署时会在你的账号里创建 D1 数据库 `msghub` 和队列 `msghub-delivery`。Worker 第一次处理请求时会在空库上自动执行 `migrations/` 中的全部迁移，不需要手动执行 SQL；之后升级代码时，新增的迁移也会在第一次请求时自动应用（也可以用 `npm run db:remote` 手动应用，两种方式共用 `d1_migrations` 记录表）。

### 配置项

| 配置 | 说明 | 设置位置 |
|---|---|---|
| `ADMIN_USERNAME` | 超级管理员用户名，1–32 位字母、数字、下划线或短横线；未设置或格式不对时超级管理员无法登录 | Worker 控制台，类型为“文本”的变量 |
| `ADMIN_PASSWORD` | 超级管理员密码，建议使用 16 位以上的随机值 | Worker Secret |
| `ADMIN_TOTP_SECRET` | 超级管理员两步验证密钥，至少 16 位的 Base32 字符（A–Z、2–7） | Worker Secret |
| 自定义域名 | `workers_dev` 和预览地址已关闭，需要绑定域名才能访问 | Worker → 设置 → 域和路由 |

`ADMIN_USERNAME` 只在控制台设置：打开 Worker 的“设置 → 变量和机密”，添加类型为“文本”的 `ADMIN_USERNAME`。程序不提供默认值，`wrangler.jsonc` 里也没有 `vars`。`keep_vars` 已开启，重新部署（包括 Git 自动部署）不会删除控制台里的变量。如果以前把 `ADMIN_USERNAME` 设成了 Secret，先删掉再按文本变量添加。修改 `ADMIN_PASSWORD` 或 `ADMIN_TOTP_SECRET` 后，超级管理员旧的登录会话会失效。

生成 `ADMIN_TOTP_SECRET`：

```sh
node -e "const a='ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';console.log(Array.from(crypto.getRandomValues(new Uint8Array(32)),b=>a[b&31]).join(''))"
```

在身份验证器中手动添加该密钥，或使用 `otpauth://totp/MsgHub:<ADMIN_USERNAME>?secret=<ADMIN_TOTP_SECRET>&issuer=MsgHub` 生成二维码（`issuer` 只影响验证器里显示的名称，可自行修改）。

### 一键部署

点击上方 **Deploy to Cloudflare** 按钮，按页面提示登录 Cloudflare，填写 `ADMIN_PASSWORD` 和 `ADMIN_TOTP_SECRET`（Secret）。Cloudflare 会把仓库复制到你的 GitHub 账号，自动创建 D1、Queue 并构建部署。完成后在 Worker 的“设置 → 变量和机密”添加文本变量 `ADMIN_USERNAME`，再[绑定自定义域名](#自定义域名)。

### 从 Git 仓库部署

1. Fork 本仓库。
2. 在 Cloudflare 控制台“存储和数据库 → Queues”创建队列 `msghub-delivery`（D1 数据库会在首次部署时自动创建）。
3. 在 [Cloudflare Workers & Pages](https://dash.cloudflare.com/?to=/:account/workers-and-pages/create) 导入 Git 仓库，选中你的 Fork。
4. 项目名称填 `msghub`（与 `wrangler.jsonc` 的 `name` 一致），构建命令留空，部署命令填 `npm run deploy`。
5. 在 Worker 的“设置 → 变量和机密”添加文本变量 `ADMIN_USERNAME`，以及 Secret `ADMIN_PASSWORD`、`ADMIN_TOTP_SECRET`。
6. [绑定自定义域名](#自定义域名)后登录。之后向 Fork 推送代码会自动重新部署。

### 命令行部署

需要 Node.js 22.12+。部署后在 Worker 控制台的“设置 → 变量和机密”添加文本变量 `ADMIN_USERNAME`（只需一次，之后部署会保留）。命令：

```sh
npm ci
npx wrangler login
npx wrangler queues create msghub-delivery
npx wrangler secret put ADMIN_PASSWORD
npx wrangler secret put ADMIN_TOTP_SECRET
npm run verify
npm run deploy
```

`verify` 做类型检查、静态构建和 Wrangler dry-run，不会部署。`deploy` 会先检查入口是 `worker/index.ts`、`keep_vars` 已开启，且 `ADMIN_PASSWORD`、`ADMIN_TOTP_SECRET` 没有写在 `vars` 里。

首次部署时 Wrangler（4.45+）会自动创建 D1 数据库，并把数据库 ID 写回 `wrangler.jsonc`。不要提交这一改动：把个人配置（账户 ID、数据库 ID、路由等）另存为 `wrangler.production.jsonc`（已被 Git 忽略），之后用 `npm run deploy:prod` 部署；需要时用 `npx wrangler d1 migrations apply DB --remote -c wrangler.production.jsonc` 手动应用迁移。

### 自定义域名

1. 域名需已接入当前 Cloudflare 账户。
2. 打开 Worker 的“设置 → 域和路由 → 添加 → 自定义域”，例如 `msg.example.com`，Cloudflare 会自动创建 DNS 记录和证书。
3. 用 `https://` 加该域名打开工作台，输入 `ADMIN_USERNAME`、`ADMIN_PASSWORD` 和身份验证器中的验证码登录。

推送地址、Webhook 地址和分享链接都按浏览器访问的域名生成，不需要另外配置站点地址。绑定了多个域名时，建议固定用其中一个管理，更换域名后记得同步更新已经分发出去的地址。

## 项目结构

```text
worker/            Cloudflare Worker 后端
  index.ts         入口：中间件、路由挂载、Queue 与 Cron 处理
  routes/          按功能拆分的 HTTP 路由（public、channels、messages、webhooks、settings、users）
  channels/        各推送渠道的配置校验与发送实现
  migrate.ts       首次请求时自动执行数据库迁移
web/               React 工作台（Vite 构建到 web/dist，由 Workers Static Assets 托管）
migrations/        D1 数据库迁移 SQL
tests/worker/      Workers 运行时测试（Vitest）
tests/e2e/         浏览器端到端测试（Playwright）
scripts/           本地初始化、迁移打包、部署前检查、本地冒烟测试
examples/          WebSocket 客户端示例
```

## 本地开发

需要 Node.js 22.12+ 及 npm。

```sh
npm ci
npm run setup:local
npm run dev
```

`setup:local` 创建 `.dev.vars`（已被 Git 忽略，权限 0600），写入 `ADMIN_USERNAME="admin"`、随机的 `ADMIN_PASSWORD` 和 Base32 格式的 `ADMIN_TOTP_SECRET`，再应用本地数据库迁移；已有文件只补充缺少的项。全程使用本地模拟资源，不需要 Cloudflare 登录。默认监听 `http://localhost:8787`，用 `admin`、`.dev.vars` 中的 `ADMIN_PASSWORD` 和按 `ADMIN_TOTP_SECRET` 生成的验证码登录。`npm run dev` 会先构建前端；开发界面时另开 `npm run dev:web` 可使用 Vite 热更新（后端仍需在 8787 运行）。

检查：

```sh
npm run check
```

`check` 运行 TypeScript 检查、前端构建、Wrangler dry-run 和 Workers 运行时测试，不发布服务。测试阻止真实网络调用，使用单独的测试数据库和测试凭据。`package.json` 将测试池依赖的 Wrangler/Miniflare 对齐到锁定版本，升级时需同时运行全部检查。修改 `wrangler.jsonc` 后运行 `npm run types` 更新 `worker-configuration.d.ts`。

浏览器测试：

```sh
# macOS 默认使用已安装的 Google Chrome；Linux/CI 先安装浏览器
npx playwright install --with-deps chromium
npm run test:e2e
```

浏览器测试会自动准备本地环境、启动服务或复用已有本地服务；只向 `none` 类型发送，不调用第三方通知平台。截图位于被忽略的 `test-results/`。`npm run test:mobile` 使用模拟 API 和 Vite 单独检查 320–1024px 的手机和平板布局，无需数据库或登录凭据。

在另一个终端保持 `npm run dev` 运行后，执行 `npm run smoke:local` 可验证真实本地 Queue 消费和 D1 持久化。本地 Cron 不会自动触发，可手动访问 `http://localhost:8787/cdn-cgi/local/scheduled` 测试定时补偿。

数据库结构变更：在 `migrations/` 新增编号递增的 SQL 文件。`dev`、`test`、`verify` 和 `deploy` 会运行 `scripts/gen-migrations.mjs`，把迁移打包进 `worker/migrations.generated.ts`（生成文件，不提交），Worker 据此自动建表和升级。

## 用户管理

使用 `ADMIN_USERNAME`、`ADMIN_PASSWORD` 和 TOTP 验证码登录，进入“用户管理 → 创建用户”，填写用户名、显示名称、初始密码和角色。只有内置超级管理员需要部署级 TOTP 密钥；管理员和普通用户仍只需用户名和密码，且不会看到验证码字段。

- **超级管理员**：由 `ADMIN_USERNAME` 指定的内置账号，可创建管理员或普通用户、调整角色、重置密码、启用/禁用和删除其他账号；自身不能被禁用或删除。
- **管理员**：可创建和管理普通用户，不能修改自己、其他管理员或超级管理员。
- **普通用户**：管理自己的渠道、消息、Webhook、分享和保留周期。管理员角色不会自动获得其他用户的消息或渠道访问权。

用户名为 1–32 位字母、数字、下划线或短横线，创建后不可修改；显示名称可使用中文，渠道名称仍为任意类型的 1–64 个 Unicode 字符。账号密码至少 8 个字符，最多 1024 字节，以 PBKDF2-SHA256（100000 次、独立随机盐）哈希存储，无需部署加密密钥。`ADMIN_PASSWORD` 只要求非空。

“设置”可修改自己的显示名称和密码。超级管理员可在统一登录表单中使用 `ADMIN_USERNAME` 和 `ADMIN_PASSWORD`，设置个人密码后也可用该密码登录；管理 API 也可直接使用 `Authorization: Bearer <ADMIN_PASSWORD>`。所有用户（含超级管理员）均在设置页管理推送鉴权，默认关闭；发送地址为 /push/用户名。开启时可填写 Token 或留空自动生成，更新时留空保留现有 Token。关闭会清除个人 Token，轮换后旧 Token 失效；独立渠道 Token 不受影响。

禁用账号会阻止登录、推送、Webhook、公开分享和后续队列投递；已经发出的第三方请求无法撤回。删除前必须禁用并等待未结束的投递处理完毕，删除会一并清除该用户的数据。

用户 API（Cookie 写请求须携带同源 Origin）：

| 方法 / 路径 | 权限 / 用途 |
|---|---|
| GET/POST /api/user | 管理员：分页搜索 / 创建用户 |
| PATCH /api/user/:id | 管理员：display_name、role、enabled、password；遵循角色层级 |
| DELETE /api/user/:id | 管理员：删除已禁用且没有未结束投递的用户 |
| GET/PUT /api/user/self | 当前用户：资料 / 修改显示名称和密码（已有密码须提供 current_password） |
| POST /api/user/self/token | 当前用户：生成 / 轮换个人推送 Token，并开启鉴权 |
| PUT /api/user/self/push-auth | 当前用户：`enabled` 开关及可选 `token` |

## 配置渠道

工作台支持渠道创建、编辑、启用/禁用、测试和删除。管理 API 支持 `Authorization: Bearer <ADMIN_PASSWORD>`，或浏览器的登录会话。
`PUT /api/channel?name=<名称>` 完整替换通道配置；`token` 省略时保留原渠道 Token，传 `null` 时清除。清除后按所属用户的推送鉴权设置决定是否需要 Token。
编辑同类型渠道时可传 `preserve_secrets:true`，空的 URL/secret 保留原值；界面默认采用此方式。要清除可选签名密钥，请用完整替换请求并省略 secret。
响应不会回传密钥或 Webhook URL。渠道名称为 1–64 个 Unicode 字符，不限制字符类型，支持中文、空格、Emoji 和标点。名称需 URL 编码后放在 `name` 查询参数中。

例如创建 Bark 渠道（把占位符替换为实际配置；用可信客户端设置请求头）：

```http
PUT /api/channel?name=phone
Authorization: Bearer <ADMIN_PASSWORD>
Content-Type: application/json

{
  "type": "bark",
  "config": {"url": "https://api.day.app", "secret": "<DEVICE_KEY>"}
}
```

| type | config | 说明 |
|---|---|---|
| none | `{}` | 仅保存；名称 `none` 已内置、不可修改 |
| bark | `url` 可选、`secret` | secret 为 Device Key，默认服务器 api.day.app |
| discord | `url` | Discord 官方 Webhook URL |
| corp | `url` | 企业微信群机器人 Webhook，含 key |
| telegram | `secret`、`account_id` | Bot Token 和默认 Chat ID |
| ding | `url`、`secret` 可选 | Webhook 和签名密钥；无密钥时不加签 |
| lark | `url`、`secret` 可选 | 飞书/Lark Webhook 和签名密钥 |
| custom | `url`、`template` | HTTPS JSON POST；任意 2xx 视为接收成功 |
| test | `app_id`、`secret`、`template_id`、`account_id` | 微信测试号；AppID、AppSecret、模板 ID、默认 OpenID |
| email | `secret`、`from`、`account_id` | Resend 邮件 API |
| lark_app | `app_id`、`secret`、`account_id`、`url` 可选 | 飞书自建应用；接收人类型:值 |
| corp_app | `app_id`、`secret`、`account_id`、`other`、`url` 可选 | 企业微信；CorpID\|AgentID；可选固定出口代理 |
| one_bot | `url`、`account_id`、`secret` 可选、`allow_cq` | OneBot 11 HTTP，默认纯文本 |
| tencent_alarm | `app_id`、`secret`、`account_id`、`other` | SecretId、SecretKey、策略 ID、地域；API 3.0 |
| client | `secret` | WebSocket 接收连接密钥（至少 32 字符） |
| group | `members` | 1–10 个 `{ "channel": "phone", "to": "" }`；不能嵌套 |

可在顶层设置 `"token": "<至少32字符的渠道Token>"` 和 `"enabled": true`。
私有 IP、裸 IP、非 HTTPS、非 443 端口、含 URL 用户名/密码或片段的端点会被拒绝；不会跟随重定向。
这只是 URL 语法防护，不是 DNS 级 SSRF 防护；当前由管理员创建的受信任用户可以配置端点。

部分渠道的补充说明（工作台中的「?」有更完整的配置步骤）：

- **email**：通过 Resend HTTP API 发送，不支持 SMTP 直连；需要 API Key 和已验证域名的发件邮箱，默认收件人最多 10 个。Markdown 会转换为清洗过的 HTML 并附带纯文本版本。
- **lark_app**：飞书自建应用，需开启机器人和发消息权限并发布。接收人格式为 `open_id:` / `user_id:` / `union_id:` / `email:` / `chat_id:` 加值；国际版 `url` 填 `https://open.larksuite.com`。
- **corp_app**：`other` 为 `app`（文本 / Markdown）或 `plugin`（微信插件链接卡片，消息须带 URL）。有可信 IP 限制时，`url` 可填你自己控制的固定出口代理，代理会收到应用 Secret 和 token。部分接收人失败不会自动重发。
- **one_bot**：连接已运行的 OneBot 11 HTTP 服务，系统追加 `/send_msg`；接收人写 `user_123` 或 `group_123`。默认把 CQ 码当文本，`allow_cq` 开启后才解析。
- **tencent_alarm**：使用 API 3.0 的 `SendCustomAlarmMsg`（TC3-HMAC-SHA256 签名），发送描述（为空时用正文），最多 1024 字节；接收人由告警策略决定。
- **client**：自己的程序通过 WebSocket 连接 `wss://你的域名/api/register_client/用户名?channel=渠道名`，用 `Authorization: Bearer <连接密钥>` 鉴权（也兼容 `?secret=`，但会出现在日志中）。每个渠道同时只保留一个连接，最长 8 小时，支持 ping/pong。收到的 JSON 含 `title`、`description`、`content`、`url`、`to`、`render_mode`、`channel`、`timestamp`、`uuid`、`delivery_id`。客户端离线时同步发送记为失败、异步发送最多尝试 4 次，没有已读回执。示例客户端：`node examples/client.mjs https://你的域名 用户名 渠道名 /path/to/secret.txt`。

各渠道均用模拟的上游响应测试，未用真实账号逐一联调；邮件、飞书/企业微信权限、OneBot、腾讯云的可用性请用自己的账号确认。

自定义模板通过 JSON 值替换避免引号注入，支持 `$title`、`$description`、`$content`、`$url`、`$to`，以及对应的 `{{title}}` 形式：

```json
{
  "type": "custom",
  "config": {
    "url": "https://your-service.example.com/notify",
    "template": {"text": "{{title}}\n{{content}}", "source": "monitor"}
  }
}
```

该模板为 JSON 对象/数组，不接受原项目未经转换的模板字符串；替换仅作用于值，不执行代码。

群组示例（须先创建子渠道）：

```json
{
  "type": "group",
  "config": {
    "members": [
      {"channel": "phone"},
      {"channel": "telegram", "to": "-100123456"}
    ]
  }
}
```

## 微信测试号

工作台“推送渠道 → 添加渠道 → 微信测试号”填写四项：

1. 在[微信测试号后台](https://mp.weixin.qq.com/debug/cgi-bin/sandbox?t=sandbox/login)获取 AppID 和 AppSecret。
2. 接收人在微信扫码关注该测试号，复制用户列表中的 OpenID（微信号字段），填为默认 OpenID。
3. 在测试号后台新增模板，复制生成的模板 ID。模板内容可直接使用：

```text
{{title.DATA}}
{{description.DATA}}
{{content.DATA}}
```

`{{text.DATA}}` 兼容原项目，映射 description；标题、描述、正文分别对应 title、description、content。微信模板不渲染 Markdown；消息 URL 用作点击跳转。发送时 `to` 或兼容参数 `openid` 可覆盖默认 OpenID，一次只向一个 OpenID 发送；多个接收人使用群组配置独立子投递。

API 配置示例：

```json
{
  "type": "test",
  "config": {
    "app_id": "<APP_ID>",
    "secret": "<APP_SECRET>",
    "template_id": "<TEMPLATE_ID>",
    "account_id": "<OPEN_ID>"
  }
}
```

AppSecret 和 access token 均明文存储于 D1。相同 AppID/AppSecret 的渠道共享 D1 缓存和刷新租约，按微信返回的 expires_in 提前刷新。AppSecret 改变后使用独立缓存；编辑时 AppSecret 留空保留原值。

发送接口明确返回 token 无效/过期时，每轮投递最多刷新并重发一次；网络超时、HTTP 429/5xx 和微信繁忙沿用投递重试策略。错误提示保留微信错误码及本地说明，不回传包含凭据的原始响应。若遇 40164，需处理账号 IP 白名单；本版不提供固定出口代理。

请求附带 delivery ID 作为 client_msg_id，利用[微信发送接口](https://developers.weixin.qq.com/doc/service/api/notify/template/api_sendtemplatemessage)提供的短期防重能力，但仍不承诺端到端恰好一次送达。接口成功仅表示微信接受请求，本版未接入送达事件回执；测试号权限及额度以微信后台为准。尚未使用真实测试号完成收信验证。

实现参考：[获取 access token](https://developers.weixin.qq.com/doc/service/api/base/api_getaccesstoken)、[原项目测试号适配器](https://github.com/songquanpeng/message-pusher/blob/fbbfa58da1b65fc5d92fae083e06bec1701f8df3/channel/wechat-test-account.go)。

## 发送消息

登录工作台后可打开侧边栏的“使用指南”，按当前账号生成 `/push/用户名` 的 POST、GET cURL 示例，并为已启用的 Webhook 显示含真实 UUID 的 POST 事件示例及适用的 GET 查询参数示例。选择渠道时，示例会按个人和渠道鉴权设置显示是否需要推送 Token；Webhook 使用独立的可选鉴权。

```http
POST /push/admin
Content-Type: application/json

{
  "channel": "phone",
  "title": "部署完成",
  "description": "服务已更新",
  "async": true
}
```

成功接收返回：

```json
{"success":true,"message":"","uuid":"<message UUID>","status":4,"queued":true}
```

- `/push/:username` 也支持 GET 查询参数及 POST `application/x-www-form-urlencoded`。GET **同样会触发发送**，例如 `curl --get 'https://msg.example.com/push/admin' --data-urlencode 'channel=none' --data-urlencode 'description=测试消息'`。查询参数会出现在 URL 和可能的访问日志中；建议优先使用 POST，不要把 Token 放进 URL。
- 默认无需 Token；在设置页启用后，Token 优先取 Bearer 头，其次请求字段，再次 URL 查询参数。推荐请求头，避免 URL 日志记录 Token。
- `channel` 是配置名称；省略时使用“设置 → 默认推送渠道”中选择的渠道，未设置时为 `none`（仅保存，不对外发送）。
- `description` 或 `content` 至少一项；有 content 的渠道优先使用 content。
- 与原源码一致：`desp` 是 content 的后备值，`short` 是 description 的后备值，`openid` 是 to 的后备值。
- `async` 支持布尔值或字符串 true/false；默认同步。异步 success 仅表示已接受并保存，不代表第三方送达。
- `render_mode` 支持 markdown/raw/code。具体 Markdown 能力取决于第三方；管理详情和分享页支持经过清洗的 Markdown；禁用脚本和外部图片，不会自动生成公开消息 URL。
- `to` 覆盖默认收件人；group 的 to 用 `|` 分隔，个数必须等于成员数。
- 请求体最多 32KiB，content 最多 16KiB；Discord 2000 字符、Telegram 4096 字符。超长消息直接失败，不自动拆分。

## API 和状态

表中的“管理”表示当前用户自己的数据，支持超级管理员 Bearer Token 或用户登录会话；个人推送 Token 不能调用管理接口。Cookie 会话的写请求必须携带本服务同源 Origin。

| 方法 / 路径 | 权限 | 用途 |
|---|---|---|
| GET /api/register_client/:username?channel=name | 客户端连接密钥 | WebSocket Upgrade；原 secret 查询参数兼容 |
| GET /api/status | 公开 | 版本、实现通道、运行模式 |
| POST /api/session | 用户名/密码请求体、同源 | 管理员和普通用户直接登录；超级管理员先返回一次性 challenge，再提交 challenge + totp 获取 8 小时 HttpOnly Cookie |
| GET /api/session | 管理 | 当前登录状态 |
| DELETE /api/session | 同源会话 | 注销，撤销服务端会话 |
| GET/POST /push/:username | 默认无需；启用后使用个人或渠道 Token | 发送消息 |
| POST /api/send | 管理 | 工作台发送消息，字段同 push |
| GET /api/message/status/:uuid | 管理 / 已开启的个人推送 Token / 原渠道 Token | `data` 为数值状态 |
| GET /api/overview | 管理 | 当前用户状态统计 |
| GET /api/channel | 管理 | 渠道列表，不返回密钥 |
| GET /api/channel?name= | 管理 | 编辑配置，密钥仅返回是否存在 |
| PUT /api/channel?name= | 管理 | 创建/替换渠道 |
| PATCH /api/channel?name= | 管理 | `{"enabled":false}` 禁用渠道 |
| DELETE /api/channel?name= | 管理 | 删除；有未完成投递或引用时拒绝 |
| GET /api/message?p=0&q=keyword&status=2&channel=phone | 管理 | 搜索、筛选、分页；每页 20 条，返回 total |
| GET /api/message/:uuid | 管理 | 正文和子投递状态、尝试次数、错误 |
| POST /api/message/:uuid/retry | 管理 | 仅重发终态消息的失败项，成功项保持不变 |
| DELETE /api/message/:uuid | 管理 | 删除已完成消息及关联数据 |
| POST /api/message/:uuid/share | 管理 | `{"hours":24}` 创建分享；支持 1/24/168 小时 |
| DELETE /api/message/:uuid/share | 管理 | 撤销分享 |
| GET /api/shared/:token | 分享 Token | 仅返回正文、标题、格式和时间 |
| GET/POST /api/webhook | 管理 | 列出/创建入站 Webhook |
| PUT/PATCH/DELETE /api/webhook/:id | 管理 | 编辑/启停/删除 |
| POST /api/webhook/:id/rotate | 管理 | 轮换 Webhook 令牌 |
| GET/POST /webhook/:id | 默认凭 URL；可选独立 Bearer Token | 按规则提取外部请求并异步推送 |
| GET/PUT /api/settings | 管理 | 消息保留天数 `retention_days`、默认推送渠道 `default_channel`；PUT 省略的字段保持不变 |

消息状态沿用原项目数值：1 同步待处理，2 全部成功，3 存在失败且所有子投递结束，4 异步待处理。
子投递状态：pending / processing / sent / failed。

`/push` 路径与主要字段兼容，但这不是原管理 API 的直接替换版。超级管理员用户名由 `ADMIN_USERNAME` 配置，其他用户使用创建时的用户名。
与原项目不同：状态查询和管理要求鉴权；推送默认免鉴权；不沿用原 Go Cookie；删除、重发和分享使用上述新版端点，原前端不能直接原样接入。

## 会话、分享与保留周期

ADMIN_PASSWORD 仅要求非空，没有单独的长度限制（请求仍受通用请求体大小限制）。`ADMIN_TOTP_SECRET` 必须是至少 16 位的 Base32 密钥，并保存为 Worker Secret。个人推送鉴权在设置页配置；渠道专用 Token 至少 32 字符。

登录后使用 8 小时 HttpOnly、SameSite=Strict Cookie，HTTPS 下增加 Secure。超级管理员密码验证通过后只签发 5 分钟、一次性且仅存哈希的登录 challenge；标准 6 位 TOTP（30 秒周期，容忍前后一个时间窗）验证成功后才创建会话。管理密码、TOTP 密钥和 challenge 都不会写入 localStorage/sessionStorage。管理员与普通用户仍使用密码直接登录。注销会撤销当前会话；密码重置、角色变更或禁用会撤销该用户所有会话，轮换 ADMIN_PASSWORD 还会撤销超级管理员会话。会话写操作校验同源 Origin；脚本使用的管理 API Bearer 鉴权继续兼容，不走浏览器 TOTP 流程。

分享必须显式创建；链接持有人可查看正文，每条消息重新创建分享会撤销旧链接，也可立即撤销。分享不会暴露渠道、收件人、错误或内部凭据。Markdown 用 DOMPurify 清洗并禁用外部图片；前端资源配置 CSP。

每位用户的保留天数默认为 **0（永久）**，可在设置页改为 1–3650。Cron 每 5 分钟清理最多 100 条已完成且超过保留时间的消息，同时清理关联投递/分享；处理中消息会保留。主动删除或自动清理消息也会清除其幂等记录。过期会话、分享、限流桶由同一 Cron 清理。

基础固定窗口限流：登录每 IP 10 次/10 分钟，push 每用户/渠道 120 次/分钟，Webhook 每入口 60 次/分钟。当前不包含多租户配额与用量计费。

## 入站 Webhook

工作台“Webhook”页面配置目标渠道、提取规则、可选条件处理规则和构造规则。默认无需 Authorization 请求头，向随机 UUID 调用地址发送 POST JSON 或 GET 查询参数即可触发；请将地址按密钥保管。目标渠道由所属用户配置，调用方不能覆盖。

编辑器中的“提取规则”把外部 JSON 或 GET 查询参数中的字段取出来：规则左边是自定义变量名，右边是请求中的字段路径。例如请求 `{"event":"部署完成","message":"服务已更新"}` 配合 `{"event":"event","text":"message"}`，会得到变量 `event=部署完成`、`text=服务已更新`。可选的“条件处理规则”使用可视化编辑器逐条添加判断和赋值，无需填写 JSON；前端会生成后端所需的 `condition_rule`。比较值可选择固定值或另一个提取变量，设置新值时可一键插入 `{{变量}}`。最后由“消息构造规则”用 `{"title":"{{event}}","description":"{{text}}"}` 生成消息。悬停或点击字段旁的 `?` 可查看帮助；变量名必须先在提取规则中定义，否则保存时会报错。

创建后在“调用信息”或“使用指南”中取得完整 UUID 地址。使用创建页面的默认规则时，可这样触发：

```sh
curl --request POST 'https://msg.example.com/webhook/<UUID>' \
  --header 'Content-Type: application/json' \
  --data-raw '{"event":"build.completed","message":"部署成功"}'
```

同一套默认规则也可通过 GET 查询参数触发：

```sh
curl --get 'https://msg.example.com/webhook/<UUID>' \
  --data-urlencode 'event=build.completed' \
  --data-urlencode 'message=部署成功'
```

将 `<UUID>` 替换为该 Webhook 的实际 UUID。GET 与 POST 共用字段提取、条件处理、模板构造、鉴权、限流和幂等逻辑，均异步发送到该 Webhook 配置的渠道；其他方法返回 405，不触发发送。

GET 查询参数按顶层字符串字段读取，例如 `message=部署成功` 对应提取路径 `message`；同名参数取最后一个值，数字条件仍可比较数值字符串。参数不会自动解析为 JSON，也不会将点分参数名展开为嵌套对象；嵌套提取路径和列表模板请继续使用 POST JSON。“使用指南”会按所选 Webhook 的规则生成适用的示例。

GET 会创建并发送消息，查询内容会出现在 URL 中；较长或敏感的事件建议使用 POST。开启鉴权时仍须通过 Authorization 请求头传 Token，不能用查询参数代替。

需要额外保护时，勾选“启用 Authorization 请求头鉴权”，调用时携带 `Authorization: Bearer <WEBHOOK_TOKEN>`。开启或轮换时仅展示一次 Token；关闭会清除旧 Token，再次开启生成新 Token。列表的“调用信息”可随时查看地址。创建 API 的 `auth_required` 默认为 `false`；编辑时省略该字段保留当前模式。

例如外部数据 `{"repository":{"name":"demo"},"status":"success","commits":[{"message":"部署完成"}]}`，前端提交和后端保存的规则结构为（条件部分由 UI 自动生成）：

```json
{
  "extract_rule": {"repo": "repository.name", "state_raw": "status", "state_text": "status", "text": "commits.0.message"},
  "condition_rule": [
    {
      "match": "all",
      "when": [{"field": "state_raw", "op": "eq", "value": "success"}],
      "set": {"state_text": "{{repo}} 部署成功"}
    }
  ],
  "construct_rule": {"title": "{{state_text}}", "content": "$text"}
}
```

条件规则使用数组，每条规则的 `match` 可为 `all` 或 `any`，`when` 支持 `eq`、`ne`、`in`、`not_in`、`contains`、`not_contains`、`starts_with`、`ends_with`、`is_empty`、`not_empty`、`gt`、`gte`、`lt`、`lte`。比较值可通过 `value_from` 引用另一个提取变量；字符串比较可设置 `case_sensitive: false`。`set` 目标必须是已定义的提取变量，新值可使用 `{{变量}}` 或 `$变量`，只替换一次且不会递归展开。所有条件和 set 模板均读取原始提取值，多条匹配规则修改同一变量时后者覆盖前者。

支持点分属性和数字数组下标，最多 20 个提取变量、20 条条件规则；缺失字段明确报错。规则不执行代码或正则表达式。**不支持原 GJSON 的通配符、过滤器、管道或修饰符**，也不自动兼容各平台的专有签名协议。构造字段限 title/description/content/url；默认 Markdown、异步发送。

需要汇总请求中的数组时，在编辑器勾选“启用列表循环模板”（构造规则增加 `"$version": 2`）。支持单层 `{{#each items}}…{{else}}空列表提示{{/each}}`、`{{item.name}}`、字符串列表的 `{{item}}` 和从 1 开始的 `{{@number}}`。下方“预览消息”可粘贴实际请求 JSON 验证结果，不保存或发送消息；未勾选时只做简单变量替换。编辑器中「消息构造规则」旁的「?」列出了完整语法和限制。

列表模板的要点：`{{else}}` 是空数组时的输出；只支持单层循环，不支持表达式和函数；循环内外部变量与 `item` 重名时用 `$item` 引用；字面量 `{{` 写成 `\{{`；`null` 输出为空。每个数组最多 100 项，一条消息累计最多循环 200 次；输出上限为标题 256、描述 8,192、正文 16,384、URL 2,048 字节，超出直接报错。

预览接口 `POST /api/webhook-preview` 与工作台使用相同的鉴权，请求体为 `{extract_rule, condition_rule, construct_rule, input}`，返回与真实发送相同校验后的消息内容；不需要已有 Webhook 或渠道，不保存、不发送。请求体上限 98,304 字节（其中 `input` 最多 32,768 字节），每个账号每分钟最多 60 次。

## 请求幂等

`/push/:username`、`/api/send`、`/webhook/:id` 支持 `Idempotency-Key` 请求头：1–128 位字母、数字或 `_ . : -`。同一入口/渠道内相同键和相同请求返回原 UUID，不创建新投递；相同键但不同正文、发送方式或解析后目标返回 409。不同用户、不同入口的键相互隔离。

并发首次写入由 D1 唯一索引和原子 batch 防重。幂等有效期等于消息记录寿命；删除或保留清理后，同键可再次创建消息。网页发送时自动生成并复用未修改表单的键。

## 异步可靠性

消息和子投递使用一个 D1 batch 原子保存，然后将 delivery ID 入队。Queue 中没有正文和密钥。
若入队失败，接口仍返回 UUID 和 `queued:false`，每 5 分钟 Cron 补偿未入队或失去租约的异步任务，每次最多 100 条。
每次 HTTP 调用超时 10 秒；子投递租约为 60 秒；最多发送 4 次。HTTP 429/5xx、Telegram 对应错误及网络超时才重试，采用退避并尊重可解析的 Retry-After 秒数。
永久业务错误直接记录失败；同步发送不会自动重试，避免客户端等待不明确。

重复队列消息会检查租约和终态；群组只重试失败的子投递。
**不承诺恰好一次送达**：上游成功但 D1 写入失败、超时实际送达等情况仍可能重复。入站幂等键解决客户端重复提交；未提供键的调用仍会创建新消息。
发送前重新读取渠道配置：禁用渠道会阻止后续投递，更新凭据会用于后续重试；不要在积压期间随意更改渠道类型或目标。
渠道配置和第三方访问令牌明文保存在 D1（请控制好 Cloudflare 账号权限），管理响应会隐藏渠道凭据。

## 安全说明

- 目前只支持管理员创建账号并分配给受信任用户，没有公共注册入口。开放公共注册前，仍需 OAuth/Turnstile、租户配额、审计和更强的出站访问策略。
- 出站 URL 只做语法级防护（拒绝私有 IP、非 HTTPS 等），不是 DNS 级 SSRF 防护。
- 密码存储参考：[Cloudflare PBKDF2 生产限制](https://github.com/cloudflare/workerd/issues/1346)。
- 发现安全问题请通过 GitHub 私密漏洞报告（Security → Report a vulnerability）联系，不要直接公开 issue。

## 来源

API 与渠道行为参考 [songquanpeng/message-pusher](https://github.com/songquanpeng/message-pusher) 提交 `fbbfa58da1b65fc5d92fae083e06bec1701f8df3`。

官方参考：
- [Workers 配置](https://developers.cloudflare.com/workers/wrangler/configuration/)
- [Deploy to Cloudflare 按钮](https://developers.cloudflare.com/workers/platform/deploy-buttons/)
- [Queues 投递语义](https://developers.cloudflare.com/queues/reference/delivery-guarantees/)
- [Telegram Bot API](https://core.telegram.org/bots/api#sendmessage)
- [Discord Webhook](https://docs.discord.com/developers/resources/webhook#execute-webhook)
- [飞书自定义机器人](https://open.feishu.cn/document/client-docs/bot-v3/add-custom-bot)
- [钉钉签名](https://open.dingtalk.com/document/robots/customize-robot-security-settings)

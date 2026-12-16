# 星驿 MsgHub

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/imvmi/MsgHub)

星驿（英文名 MsgHub）是运行在 Cloudflare Workers 上的多用户消息推送服务，兼容 [message-pusher](https://github.com/songquanpeng/message-pusher) 的推送 API 和渠道类型。
技术栈：TypeScript、Hono、React、Workers Static Assets、D1、Queues、Durable Objects。

## 功能

- 支持 `none`、`bark`、`discord`、`corp`、`telegram`、`ding`、`lark`、`custom`、`group`、`test`（微信测试号）、`email`、`lark_app`、`corp_app`、`one_bot`、`tencent_alarm` 和 `client`，覆盖原项目全部 16 类渠道。添加渠道时点击渠道类型旁的「?」可查看该渠道的配置说明。
- 网页工作台：多用户与角色、渠道管理、消息搜索/筛选、失败项重发、Markdown 详情、限时分享、保留周期。
- 入站 Webhook：字段提取、可视化条件规则、列表循环模板，支持 POST JSON 和 GET 查询参数。
- 同步/异步发送、Queue 重试与 Cron 补偿、请求幂等、基础限流；超级管理员使用密码 + TOTP 两步登录。

## 部署

需要一个 Cloudflare 账号（免费计划即可）。部署时会自动创建 D1 数据库 `msghub`、队列 `msghub-delivery` 和存放 WebSocket 连接的 Durable Object；数据库表在 Worker 第一次处理请求时自动建好，无需手动执行 SQL。

### 配置项

| 配置                | 说明                                                                                      | 设置位置                          |
| ------------------- | ----------------------------------------------------------------------------------------- | --------------------------------- |
| `ADMIN_USERNAME`    | 超级管理员用户名，1–32 位字母、数字、下划线或短横线；未设置或格式不对时超级管理员无法登录 | Worker 控制台，类型为“文本”的变量 |
| `ADMIN_PASSWORD`    | 超级管理员密码，建议使用 16 位以上的随机值                                                | Worker Secret                     |
| `ADMIN_TOTP_SECRET` | 超级管理员两步验证密钥，至少 16 位的 Base32 字符（A–Z、2–7）                              | Worker Secret                     |
| 自定义域名          | `workers_dev` 和预览地址已关闭，需要绑定域名才能访问                                      | Worker → 设置 → 域和路由          |

`ADMIN_USERNAME` 请在控制台“设置 → 变量和机密”里添加为“文本”类型的变量。`wrangler.jsonc` 开启了 `keep_vars`，之后重新部署不会把它删掉。

生成 `ADMIN_TOTP_SECRET`：

```sh
node -e "const a='ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';console.log(Array.from(crypto.getRandomValues(new Uint8Array(32)),b=>a[b&31]).join(''))"
```

然后在身份验证器（如 Google Authenticator）中手动添加这个密钥。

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

`verify` 只做检查，不会部署。首次部署后 Wrangler 会把数据库 ID 写回 `wrangler.jsonc`；如果你也在维护 Fork，不要提交这一改动，可以把它另存为被 Git 忽略的 `wrangler.production.jsonc`，以后用 `npm run deploy:prod` 部署。

### 自定义域名

1. 域名需已接入当前 Cloudflare 账户。
2. 打开 Worker 的“设置 → 域和路由 → 添加 → 自定义域”，例如 `msg.example.com`，Cloudflare 会自动创建 DNS 记录和证书。
3. 用 `https://` 加该域名打开工作台，输入 `ADMIN_USERNAME`、`ADMIN_PASSWORD` 和身份验证器中的验证码登录。

推送地址和 Webhook 地址按访问的域名生成，更换域名后记得更新已经分发出去的地址。

## 项目结构

```text
worker/            Cloudflare Worker 后端
  index.ts         入口：中间件、路由挂载、Queue 与 Cron 处理
  routes/          按功能拆分的 HTTP 路由（public、channels、messages、webhooks、settings、users）
  channels/        推送渠道：plugins/ 下每种渠道一个文件，index.ts 负责注册
  migrate.ts       首次请求时自动执行数据库迁移
shared/            前后端共用的 API 类型与渠道列表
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

`setup:local` 生成被 Git 忽略的 `.dev.vars`（用户名 `admin`、随机密码和 TOTP 密钥）并初始化本地数据库，全程不需要登录 Cloudflare。打开 `http://localhost:8787`，用 `.dev.vars` 里的密码和按 TOTP 密钥生成的验证码登录。开发界面时可另开 `npm run dev:web` 使用 Vite 热更新。

```sh
npm run format      # Prettier 格式化并自动修复 ESLint 问题
npm run check       # 代码检查、类型检查、构建、dry-run 和后端测试
npm run test:e2e    # 浏览器测试，需先 npx playwright install chromium
```

修改数据库结构时，在 `migrations/` 新增编号递增的 SQL 文件即可，Worker 会在启动后自动应用。

## 使用

登录工作台后：

1. 在「推送渠道」添加渠道。点击渠道类型旁的「?」查看该渠道需要哪些配置。
2. 打开「使用指南」，复制按你的账号生成的推送示例，例如：

```sh
curl -X POST 'https://msg.example.com/push/<用户名>' \
  -H 'Content-Type: application/json' \
  -d '{"channel":"<渠道名>","title":"部署完成","description":"服务已更新"}'
```

3. 在「消息中心」查看发送结果，失败的消息可以重发或分享。

需要接收第三方系统的事件时，在「Webhook」页面配置字段提取和消息模板，编辑器里的「?」有示例。超级管理员可在「用户管理」创建管理员和普通用户，各用户的数据相互隔离；推送鉴权、默认推送渠道和消息保留天数在「设置」页配置。

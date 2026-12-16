import { useEffect, useState } from 'react';
import { api, type Account, type Channel, type Hook } from './api';
import { ErrorNotice } from './ui';
import './guide.css';
import { exampleEvent } from './webhook-example';

interface GuideProfile {
  push_path: string;
  push_auth_required: boolean;
}

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

export function Guide({ account }: { account: Account }) {
  const [profile, setProfile] = useState<GuideProfile>();
  const [channels, setChannels] = useState<Channel[]>([]);
  const [hooks, setHooks] = useState<Hook[]>([]);
  const [selected, setSelected] = useState('none');
  const [selectedHook, setSelectedHook] = useState('');
  const [error, setError] = useState('');
  const [copied, setCopied] = useState('');

  useEffect(() => {
    let active = true;
    Promise.all([
      api<GuideProfile>('/user/self'),
      api<Channel[]>('/channel'),
      api<Hook[]>('/webhook'),
    ])
      .then(([user, list, webhooks]) => {
        if (active) {
          setProfile(user.data);
          setChannels(list.data);
          setHooks(webhooks.data);
          setSelectedHook(webhooks.data.find((hook) => Boolean(hook.enabled))?.id || '');
        }
      })
      .catch((e) => {
        if (active) setError((e as Error).message);
      });
    return () => {
      active = false;
    };
  }, []);

  const available = channels.filter((channel) => Boolean(channel.enabled));
  const chosen = available.find((channel) => channel.name === selected);
  const needsToken = Boolean(profile?.push_auth_required || chosen?.has_token);
  const pushUrl =
    location.origin + (profile?.push_path || `/push/${encodeURIComponent(account.username)}`);
  const payload = { channel: selected, title: '部署完成', description: '服务已更新', async: true };
  const postCurl = [
    `curl --request POST ${shellQuote(pushUrl)}`,
    "  --header 'Content-Type: application/json'",
    ...(needsToken ? ["  --header 'Authorization: Bearer <PUSH_TOKEN>'"] : []),
    `  --data-raw ${shellQuote(JSON.stringify(payload, null, 2))}`,
  ].join(' \\' + '\n');
  const getCurl = [
    `curl --get ${shellQuote(pushUrl)}`,
    `  --data-urlencode ${shellQuote(`channel=${selected}`)}`,
    "  --data-urlencode 'title=部署完成'",
    "  --data-urlencode 'description=服务已更新'",
    "  --data-urlencode 'async=true'",
    ...(needsToken ? ["  --header 'Authorization: Bearer <PUSH_TOKEN>'"] : []),
  ].join(' \\' + '\n');
  const availableHooks = hooks.filter((hook) => Boolean(hook.enabled));
  const hook = availableHooks.find((item) => item.id === selectedHook);
  const hookUrl = location.origin + `/webhook/${hook?.id || '<UUID>'}`;
  const hookEvent = exampleEvent(hook);
  const supportsGet = Object.values(hookEvent).every((value) => typeof value === 'string');
  const webhookCurl = [
    `curl --request POST ${shellQuote(hookUrl)}`,
    "  --header 'Content-Type: application/json'",
    ...(hook?.auth_required ? ["  --header 'Authorization: Bearer <WEBHOOK_TOKEN>'"] : []),
    `  --data-raw ${shellQuote(JSON.stringify(hookEvent, null, 2))}`,
  ].join(' \\' + '\n');
  const webhookGetCurl = [
    `curl --get ${shellQuote(hookUrl)}`,
    ...(hook?.auth_required ? ["  --header 'Authorization: Bearer <WEBHOOK_TOKEN>'"] : []),
    ...Object.entries(hookEvent).map(
      ([key, value]) => `  --data-urlencode ${shellQuote(`${key}=${value}`)}`,
    ),
  ].join(' \\' + '\n');

  async function copy(value: string, kind: string) {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(kind);
    } catch {
      setCopied(`error:${kind}`);
    }
  }

  return (
    <div className="guide">
      <div className="page-heading">
        <div>
          <div className="eyebrow">GET STARTED</div>
          <h1>
            使用指南<span className="title-dot">.</span>
          </h1>
          <p>从创建渠道到用 API 发送第一条消息。</p>
        </div>
      </div>
      <ErrorNotice error={error} />
      <section className="guide-steps" aria-label="快速开始">
        <article>
          <span>01</span>
          <h2>准备渠道</h2>
          <p>在“推送渠道”创建并启用接收端。首次体验可选内置 none，只保存消息，不向外发送。</p>
          <a href="#channels">前往推送渠道 →</a>
        </article>
        <article>
          <span>02</span>
          <h2>调用推送 API</h2>
          <p>直接推送可用账号地址；接入外部事件可用含 UUID 的 Webhook 地址。选择适合你的示例。</p>
          <a href="#api-example">查看调用示例 ↓</a>
        </article>
        <article>
          <span>03</span>
          <h2>查看结果</h2>
          <p>接口返回消息 UUID。异步请求被接受后，在“消息中心”查看最终投递状态和失败原因。</p>
          <a href="#messages">前往消息中心 →</a>
        </article>
      </section>

      <section className="panel guide-panel" id="api-example">
        <div className="panel-heading">
          <div>
            <h2>按用户名发送 · POST / GET</h2>
            <p>使用当前账号的推送地址；示例中的标题和内容可直接替换。</p>
          </div>
        </div>
        <div className="guide-body">
          <div className="guide-example-controls">
            <label>
              目标渠道
              <select
                value={selected}
                onChange={(e) => {
                  setSelected(e.target.value);
                  setCopied('');
                }}
              >
                <option value="none">none · 仅保存</option>
                {available.map((channel) => (
                  <option key={channel.name} value={channel.name}>
                    {channel.name}
                    {channel.has_token ? ' · 需 Token' : ''}
                  </option>
                ))}
              </select>
            </label>
            <div>
              <span className="guide-label">当前账号的推送地址</span>
              <code className="guide-url">{pushUrl}</code>
            </div>
          </div>
          {profile ? (
            <>
              <div className="guide-code-heading">
                <strong>POST JSON · 推荐</strong>
                <button
                  type="button"
                  className="secondary small"
                  onClick={() => copy(postCurl, 'post')}
                >
                  复制 POST 命令
                </button>
              </div>
              <pre className="guide-code">
                <code>{postCurl}</code>
              </pre>
              {copied === 'post' && (
                <p className="guide-copy-status" role="status">
                  已复制
                </p>
              )}
              {copied === 'error:post' && (
                <p className="guide-copy-status" role="status">
                  复制失败，请手动选择代码
                </p>
              )}
              <div className="guide-code-heading">
                <strong>GET 查询参数 · 简短消息</strong>
                <button
                  type="button"
                  className="secondary small"
                  onClick={() => copy(getCurl, 'get')}
                >
                  复制 GET 命令
                </button>
              </div>
              <pre className="guide-code">
                <code>{getCurl}</code>
              </pre>
              {copied === 'get' && (
                <p className="guide-copy-status" role="status">
                  已复制
                </p>
              )}
              {copied === 'error:get' && (
                <p className="guide-copy-status" role="status">
                  复制失败，请手动选择代码
                </p>
              )}
              <p className="guide-tip">
                GET 同样会创建并发送消息；参数需放在 URL 查询字符串中。建议优先使用
                POST，避免正文出现在 URL、访问日志或被意外预取。Token 请放在 Authorization
                请求头，不要写入 URL。
              </p>
              <p className="guide-tip">
                {selected === 'none'
                  ? '当前选择 none：只记录消息，不会通知第三方。'
                  : '当前选择真实渠道：运行命令后会尝试向该渠道发送通知。'}
                {profile.push_auth_required
                  ? '请将 <PUSH_TOKEN> 换成“设置”中的个人推送 Token；如果该渠道也设置了专用 Token，使用它也可以。'
                  : chosen?.has_token
                    ? '此渠道设置了专用 Token，请将 <PUSH_TOKEN> 换成该渠道 Token。'
                    : '当前配置允许不带 Token 推送；如果之后开启推送鉴权，命令需要加入 Authorization 请求头。'}
              </p>
            </>
          ) : (
            <p className="muted">正在读取账号设置和渠道列表…</p>
          )}
        </div>
      </section>

      <section className="panel guide-panel" id="webhook-example">
        <div className="panel-heading">
          <div>
            <h2>通过 Webhook UUID 发送 · POST / GET</h2>
            <p>Webhook 将 JSON 事件或 GET 查询参数按你配置的规则转换为消息，并异步交给目标渠道。</p>
          </div>
        </div>
        <div className="guide-body">
          <div className="guide-example-controls">
            <label>
              选择 Webhook
              <select
                value={selectedHook}
                onChange={(e) => {
                  setSelectedHook(e.target.value);
                  setCopied('');
                }}
              >
                <option value="">
                  {availableHooks.length ? '请选择 Webhook' : '尚未创建已启用的 Webhook'}
                </option>
                {availableHooks.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name} · {item.channel}
                  </option>
                ))}
              </select>
            </label>
            <div>
              <span className="guide-label">调用地址（含 UUID）</span>
              <code className="guide-url guide-hook-url">{hookUrl}</code>
            </div>
          </div>
          <div className="guide-code-heading">
            <strong>POST JSON · 根据提取规则生成事件示例</strong>
            <button
              type="button"
              className="secondary small"
              onClick={() => copy(webhookCurl, 'webhook')}
            >
              复制 Webhook 命令
            </button>
          </div>
          <pre className="guide-code guide-hook-code">
            <code>{webhookCurl}</code>
          </pre>
          {copied === 'webhook' && (
            <p className="guide-copy-status" role="status">
              已复制
            </p>
          )}
          {copied === 'error:webhook' && (
            <p className="guide-copy-status" role="status">
              复制失败，请手动选择代码
            </p>
          )}
          {supportsGet ? (
            <>
              <div className="guide-code-heading">
                <strong>GET 查询参数 · 根据提取规则生成示例</strong>
                <button
                  type="button"
                  className="secondary small"
                  onClick={() => copy(webhookGetCurl, 'webhook-get')}
                >
                  复制 Webhook GET 命令
                </button>
              </div>
              <pre className="guide-code guide-hook-get-code">
                <code>{webhookGetCurl}</code>
              </pre>
              {copied === 'webhook-get' && (
                <p className="guide-copy-status" role="status">
                  已复制
                </p>
              )}
              {copied === 'error:webhook-get' && (
                <p className="guide-copy-status" role="status">
                  复制失败，请手动选择代码
                </p>
              )}
            </>
          ) : (
            <p className="guide-tip">当前规则需要嵌套对象或数组，请使用上方 POST JSON 示例。</p>
          )}
          <p className="guide-tip">
            {hook
              ? `当前示例使用“${hook.name}”的真实 UUID，事件字段按它的提取规则生成；实际发送的数据也必须匹配这些字段。`
              : '先到“Webhook”创建并启用一个 Webhook，再从此处选择它；上方 <UUID> 只是占位符。'}
            {hook?.auth_required
              ? '此 Webhook 已启用独立鉴权，请将 <WEBHOOK_TOKEN> 换成创建或重置时保存的 Token；个人推送 Token 不适用。'
              : 'Webhook 鉴权默认关闭，持有完整 URL 即可调用，请妥善保管。'}
            GET
            同样会触发发送，并执行字段提取、条件处理和模板构造。查询参数按顶层字符串字段读取，同名参数取最后一个值；嵌套对象和列表请使用
            POST JSON。Token 请放在 Authorization 请求头。
          </p>
          <a href="#webhooks">前往 Webhook 管理 →</a>
        </div>
      </section>

      <div className="guide-details">
        <section className="panel guide-panel">
          <div className="panel-heading">
            <div>
              <h2>请求字段</h2>
              <p>请求体为 JSON；description 和 content 至少提供一个。</p>
            </div>
          </div>
          <div className="guide-body">
            <dl className="guide-fields">
              <div>
                <dt>channel</dt>
                <dd>已创建的渠道名称。建议总是填写；none 仅保存。</dd>
              </div>
              <div>
                <dt>title</dt>
                <dd>可选标题；不填时使用默认标题。</dd>
              </div>
              <div>
                <dt>description / content</dt>
                <dd>消息描述或正文，至少一个非空。多数渠道优先使用 content。</dd>
              </div>
              <div>
                <dt>async</dt>
                <dd>true 表示先入队、稍后投递；默认 false，同步尝试发送。</dd>
              </div>
              <div>
                <dt>to</dt>
                <dd>可选，覆盖渠道的默认接收人；具体格式由渠道决定。</dd>
              </div>
              <div>
                <dt>render_mode</dt>
                <dd>可选：markdown（默认）、raw 或 code。效果取决于渠道。</dd>
              </div>
            </dl>
          </div>
        </section>
        <section className="panel guide-panel">
          <div className="panel-heading">
            <div>
              <h2>返回值与鉴权</h2>
              <p>接受请求与实际送达是两件事。</p>
            </div>
          </div>
          <div className="guide-body guide-notes">
            <p>
              <code>{'{"success":true,"uuid":"…","status":4,"queued":true}'}</code>{' '}
              表示异步请求已保存并入队，不代表第三方已经收到。
            </p>
            <p>
              状态码：1 等待发送、2 发送成功、3 发送失败、4
              队列处理中。登录后可在“消息中心”查看详情；持有有效推送 Token 时可调用{' '}
              <code>GET /api/message/status/消息UUID</code> 查询。
            </p>
            <p>
              推送鉴权默认关闭。开启后使用 <code>Authorization: Bearer &lt;PUSH_TOKEN&gt;</code>
              。个人推送 Token 在“设置”中生成或配置；它与登录密码不同，也不能调用管理 API。渠道专用
              Token 也会单独要求鉴权。
            </p>
            <p>
              需要避免网络重试产生重复消息时，可加 <code>Idempotency-Key</code>{' '}
              请求头，并为每条新消息使用不同的键。
            </p>
            <p>
              <code>POST /api/send</code> 供已登录的工作台会话使用。外部脚本请调用上方{' '}
              <code>/push/用户名</code> 地址。
            </p>
            <a href="#settings">前往设置管理推送 Token →</a>
          </div>
        </section>
      </div>
    </div>
  );
}

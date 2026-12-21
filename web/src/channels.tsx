import { useEffect, useState, type FormEvent } from 'react';
import { api, labels, type Channel } from './api';
import { Empty, ErrorNotice, Icon, Modal } from './ui';
import { ChannelHelp } from './channel-help';
import {
  CustomHttpFields,
  defaultTemplates,
  formObject,
  formRows as rowsFromTemplate,
  newHeader,
  type HeaderRow,
} from './custom-http';
import type { CustomBodyType } from '../../shared/api';

function Editor({
  editing,
  onClose,
  onSave,
}: {
  editing: string;
  onClose: () => void;
  onSave: () => void;
}) {
  const [name, setName] = useState(editing),
    [type, setType] = useState('bark'),
    [url, setUrl] = useState(''),
    [secret, setSecret] = useState('');
  const [account, setAccount] = useState(''),
    [appId, setAppId] = useState(''),
    [templateId, setTemplateId] = useState(''),
    [from, setFrom] = useState(''),
    [other, setOther] = useState(''),
    [allowCq, setAllowCq] = useState(false);
  const [token, setToken] = useState(''),
    [clearToken, setClearToken] = useState(false),
    [json, setJson] = useState(''),
    [enabled, setEnabled] = useState(true),
    [method, setMethod] = useState('POST'),
    [bodyType, setBodyType] = useState<CustomBodyType>('json'),
    [headers, setHeaders] = useState<HeaderRow[]>([]),
    [formFields, setFormFields] = useState<HeaderRow[]>([]),
    [old, setOld] = useState<Channel>(),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  useEffect(() => {
    if (editing)
      api<Channel>(`/channel?name=${encodeURIComponent(editing)}`)
        .then((r) => {
          setOld(r.data);
          setType(r.data.type);
          setEnabled(!!r.data.enabled);
          setUrl(r.data.url ?? '');
          setSecret(r.data.secret ?? '');
          setToken(r.data.token ?? '');
          setAccount(String(r.data.config?.account_id || ''));
          setAppId(String(r.data.config?.app_id || ''));
          setTemplateId(String(r.data.config?.template_id || ''));
          setFrom(String(r.data.config?.from || ''));
          setOther(String(r.data.config?.other || ''));
          setAllowCq(r.data.config?.allow_cq === true);
          const cfg = r.data.config ?? {};
          const format = (cfg.body_type as CustomBodyType | undefined) ?? 'json';
          setMethod(String(cfg.method || 'POST'));
          if (format === 'form') setFormFields(rowsFromTemplate(cfg.template));
          setBodyType(format);
          setHeaders(
            ((cfg.headers as { name: string; value: string }[] | undefined) ?? []).map((h) => ({
              ...newHeader(h.name, h.value),
              stored: h.value === '',
            })),
          );
          setJson(
            r.data.type === 'custom' && format === 'text'
              ? String(cfg.template ?? '')
              : r.data.type === 'custom' && cfg.template === undefined
                ? defaultTemplates[format]
                : JSON.stringify(r.data.type === 'group' ? cfg.members : cfg.template, null, 2) ||
                  '',
          );
        })
        .catch((e) => setError(e.message));
  }, [editing]);
  async function save(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      let config: Record<string, unknown> = {
        url,
        secret,
        account_id: account,
        app_id: appId,
        template_id: templateId,
        from,
        other,
        allow_cq: allowCq,
      };
      if (type === 'custom') {
        config.method = method;
        config.body_type = bodyType;
        config.headers = headers
          .filter((h) => h.name.trim() || h.value.trim())
          .map(({ name, value }) => ({ name: name.trim(), value }));
        if (method !== 'GET')
          config.template =
            bodyType === 'text'
              ? json
              : bodyType === 'form'
                ? formObject(formFields)
                : JSON.parse(json);
      }
      if (type === 'group') config = { members: JSON.parse(json) };
      const body = {
        type,
        config,
        enabled,
        ...(editing ? { preserve_secrets: true } : {}),
        ...(clearToken ? { token: null } : token ? { token } : {}),
      };
      await api(`/channel?name=${encodeURIComponent(name)}`, 'PUT', body);
      onSave();
    } catch (e) {
      setError(
        e instanceof SyntaxError ? 'JSON 格式无效，请检查模板或群组配置。' : (e as Error).message,
      );
    } finally {
      setBusy(false);
    }
  }
  const changeType = (value: string) => {
    setType(value);
    setUrl('');
    setSecret('');
    setAccount('');
    setAppId('');
    setOther(value === 'tencent_alarm' ? 'ap-guangzhou' : value === 'corp_app' ? 'app' : '');
    setMethod('POST');
    setBodyType('json');
    setHeaders([]);
    setFormFields([]);
    setJson(
      value === 'group'
        ? '[\n  {"channel": "none", "to": ""}\n]'
        : '{\n  "text": "{{title}}\\n{{content}}"\n}',
    );
  };
  const urlLabel =
    type === 'bark'
      ? '服务器 URL'
      : type === 'one_bot'
        ? 'OneBot 服务器 URL'
        : type === 'corp_app'
          ? '企业微信 API / 固定出口代理（选填）'
          : type === 'lark_app'
            ? '飞书 / Lark API 地址（选填）'
            : 'Webhook URL';
  const secretLabel =
    type === 'test' || type === 'lark_app'
      ? 'AppSecret'
      : type === 'corp_app'
        ? '应用 Secret'
        : type === 'tencent_alarm'
          ? 'SecretKey'
          : type === 'email'
            ? 'Resend API Key'
            : type === 'one_bot'
              ? 'OneBot Access Token（选填）'
              : type === 'telegram'
                ? 'Bot Token'
                : type === 'bark'
                  ? 'Device Key'
                  : '签名密钥（选填）';
  return (
    <Modal title={editing ? '编辑渠道' : '添加推送渠道'} onClose={onClose}>
      <form onSubmit={save}>
        <div className="form-grid">
          <label>
            渠道名称
            <input
              required
              disabled={!!editing}
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="1–64 个字符，例如：我的手机 📱"
            />
          </label>
          <label>
            <span className="label-help">
              渠道类型
              <ChannelHelp type={type} />
            </span>
            <select
              aria-label="渠道类型"
              value={type}
              disabled={!!editing}
              onChange={(e) => changeType(e.target.value)}
            >
              {Object.entries(labels).map(([key, label]) => (
                <option key={key} value={key}>
                  {label}
                </option>
              ))}
            </select>
          </label>
        </div>
        {!['none', 'group', 'telegram', 'test', 'email', 'tencent_alarm'].includes(type) && (
          <label>
            {urlLabel}
            <input
              type="url"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder={
                old?.has_url
                  ? '已配置，留空保留'
                  : type === 'bark'
                    ? 'https://api.day.app'
                    : type === 'lark_app'
                      ? 'https://open.feishu.cn'
                      : type === 'corp_app'
                        ? 'https://qyapi.weixin.qq.com'
                        : 'https://…'
              }
            />
          </label>
        )}
        {[
          'bark',
          'telegram',
          'ding',
          'lark',
          'test',
          'email',
          'lark_app',
          'corp_app',
          'one_bot',
          'tencent_alarm',
        ].includes(type) && (
          <label>
            {secretLabel}
            <input
              autoComplete="off"
              spellCheck={false}
              value={secret}
              onChange={(e) => setSecret(e.target.value)}
              placeholder={old?.has_secret ? '已配置，留空保留' : '输入渠道凭据'}
            />
          </label>
        )}
        {['test', 'lark_app', 'corp_app', 'tencent_alarm'].includes(type) && (
          <label>
            {type === 'corp_app'
              ? 'CorpID | AgentID'
              : type === 'tencent_alarm'
                ? 'SecretId'
                : 'AppID'}
            <input
              required
              value={appId}
              onChange={(e) => setAppId(e.target.value)}
              placeholder={
                type === 'corp_app'
                  ? 'ww123456|1000002'
                  : type === 'tencent_alarm'
                    ? 'AKID…'
                    : '应用的 AppID'
              }
            />
          </label>
        )}
        {type === 'test' && (
          <>
            <label>
              模板 ID
              <input
                required
                value={templateId}
                onChange={(e) => setTemplateId(e.target.value)}
                placeholder="测试号模板消息 ID"
              />
            </label>
            <label>
              默认 OpenID
              <input
                required
                value={account}
                onChange={(e) => setAccount(e.target.value)}
                placeholder="扫码关注后，用户列表中的微信号 / OpenID"
              />
            </label>
            <div className="notice">
              <p>
                接收人需先关注该测试号。可在
                <a
                  href="https://mp.weixin.qq.com/debug/cgi-bin/sandbox?t=sandbox/login"
                  target="_blank"
                  rel="noreferrer"
                >
                  微信测试号后台 ↗
                </a>
                创建模板，内容如下：
              </p>
              <pre>{'{{title.DATA}}\n{{description.DATA}}\n{{content.DATA}}'}</pre>
              <p>
                也兼容 {'{{text.DATA}}'}（描述）。消息按纯文本发送；指定接收人可覆盖默认 OpenID。
              </p>
            </div>
          </>
        )}
        {type === 'telegram' && (
          <label>
            默认 Chat ID
            <input
              required
              value={account}
              onChange={(e) => setAccount(e.target.value)}
              placeholder="例如：-100123456789"
            />
          </label>
        )}
        {type === 'email' && (
          <>
            <label>
              发件邮箱
              <input
                required
                type="email"
                value={from}
                onChange={(e) => setFrom(e.target.value)}
                placeholder="notify@已验证的域名"
              />
            </label>
            <label>
              默认收件邮箱
              <input
                required
                value={account}
                onChange={(e) => setAccount(e.target.value)}
                placeholder="you@example.com，多个用 | 分隔"
              />
            </label>
            <div className="notice">
              通过 Resend HTTP API 发送，需验证发件域名并配置 API Key。支持 Markdown
              邮件；消息的接收人字段可覆盖默认邮箱。
            </div>
          </>
        )}
        {type === 'lark_app' && (
          <>
            <label>
              默认飞书接收人
              <input
                required
                value={account}
                onChange={(e) => setAccount(e.target.value)}
                placeholder="open_id:ou_xxx 或 chat_id:oc_xxx"
              />
            </label>
            <div className="notice">
              使用自建应用，启用机器人和发送消息权限并发布。支持
              open_id、user_id、union_id、email、chat_id，格式为 类型:值。国际版填写
              https://open.larksuite.com。
            </div>
          </>
        )}
        {type === 'corp_app' && (
          <>
            <label>
              默认企业微信接收人
              <input
                required
                value={account}
                onChange={(e) => setAccount(e.target.value)}
                placeholder="UserID，多个用 | 分隔，或 @all"
              />
            </label>
            <label>
              客户端类型
              <select value={other || 'app'} onChange={(e) => setOther(e.target.value)}>
                <option value="app">企业微信应用（文本 / Markdown）</option>
                <option value="plugin">微信插件（链接卡片）</option>
              </select>
            </label>
            <div className="notice">
              接收人须在应用可见范围。插件模式发送时须提供消息 URL；如有可信 IP
              限制，请使用你控制的固定出口代理，代理会收到应用凭据。
            </div>
          </>
        )}
        {type === 'one_bot' && (
          <>
            <label>
              默认 OneBot 接收人
              <input
                required
                value={account}
                onChange={(e) => setAccount(e.target.value)}
                placeholder="user_123456 或 group_123456"
              />
            </label>
            <label className="checkbox">
              <input
                type="checkbox"
                checked={allowCq}
                onChange={(e) => setAllowCq(e.target.checked)}
              />
              解析 CQ 码（默认按纯文本发送）
            </label>
            <div className="notice">
              需已运行的 OneBot 11 HTTP 服务。填写 HTTPS 根地址，系统追加 /send_msg；QQ
              登录与机器人进程由外部服务负责。
            </div>
          </>
        )}
        {type === 'tencent_alarm' && (
          <>
            <label>
              告警策略 ID
              <input
                required
                value={account}
                onChange={(e) => setAccount(e.target.value)}
                placeholder="policy-…"
              />
            </label>
            <label>
              腾讯云地域
              <input
                required
                value={other}
                onChange={(e) => setOther(e.target.value)}
                placeholder="ap-guangzhou"
              />
            </label>
            <div className="notice">
              使用 API 3.0 的 SendCustomAlarmMsg 和 TC3
              签名。需账号已开通该能力、配置策略通知接收人及 CAM
              权限；可用性和费用以腾讯云账号为准。
            </div>
          </>
        )}
        {type === 'custom' && (
          <CustomHttpFields
            method={method}
            setMethod={setMethod}
            bodyType={bodyType}
            setBodyType={setBodyType}
            template={json}
            setTemplate={setJson}
            headers={headers}
            setHeaders={setHeaders}
            formFields={formFields}
            setFormFields={setFormFields}
          />
        )}
        {type === 'group' && (
          <label>
            群组成员（JSON 数组）
            <textarea
              className="code-input"
              rows={7}
              required
              value={json}
              onChange={(e) => setJson(e.target.value)}
            />
            <small>子渠道需先创建；最多 10 个，不可嵌套群组。</small>
          </label>
        )}
        <details>
          <summary>高级设置</summary>
          <label>
            专用推送 Token（选填）
            <input
              minLength={32}
              autoComplete="off"
              spellCheck={false}
              value={token}
              onChange={(e) => setToken(e.target.value)}
              placeholder={
                old?.has_token
                  ? '已有 Token（旧版本保存，无法显示；重新填写后可见），留空保留'
                  : '至少 32 字符；留空使用个人推送 Token'
              }
            />
          </label>
          {old?.has_token && (
            <label className="checkbox">
              <input
                type="checkbox"
                checked={clearToken}
                onChange={(e) => setClearToken(e.target.checked)}
              />
              清除专用 Token
            </label>
          )}
        </details>
        <label className="checkbox">
          <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
          启用该渠道
        </label>
        <ErrorNotice error={error} />
        <div className="modal-actions">
          <button className="secondary" type="button" onClick={onClose}>
            取消
          </button>
          <button className="primary" disabled={busy || (!!editing && !old)}>
            {busy ? '正在保存…' : '保存渠道'}
          </button>
        </div>
      </form>
    </Modal>
  );
}
export function Channels({ notify }: { notify: (s: string) => void }) {
  const [items, setItems] = useState<Channel[]>([]),
    [editor, setEditor] = useState<string | null>(null),
    [error, setError] = useState(''),
    [busy, setBusy] = useState('');
  const load = () =>
    api<Channel[]>('/channel')
      .then((r) => setItems(r.data))
      .catch((e) => setError(e.message));
  useEffect(() => {
    void load();
  }, []);
  async function action(name: string, kind: string) {
    setBusy(name);
    setError('');
    try {
      if (kind === 'test') {
        await api(
          '/send',
          'POST',
          {
            channel: name,
            title: '渠道测试',
            description: '这是一条来自星驿的测试消息。',
            content: '这是测试消息的正文，用于确认渠道内容字段显示正常。',
            async: true,
          },
          crypto.randomUUID(),
        );
        notify('测试消息已提交，请到“消息”页查看结果。');
      } else if (kind === 'delete') {
        if (!confirm(`删除渠道 ${name}？`)) return;
        await api(`/channel?name=${encodeURIComponent(name)}`, 'DELETE');
        notify('渠道已删除');
      } else {
        await api(`/channel?name=${encodeURIComponent(name)}`, 'PATCH', {
          enabled: !items.find((c) => c.name === name)?.enabled,
        });
      }
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy('');
    }
  }
  return (
    <>
      <div className="page-heading">
        <div>
          <h1>渠道</h1>
        </div>
        <button className="primary" onClick={() => setEditor('')}>
          <Icon name="plus" />
          添加渠道
        </button>
      </div>
      <ErrorNotice error={error} />
      <div className="channel-grid">
        <article className="channel-card builtin">
          <div className="channel-card-top">
            <span className="badge sent">
              <i />
              内置
            </span>
          </div>
          <h2>none</h2>
          <p>仅保存消息，不向外部平台发送。</p>
          <div className="channel-card-footer">
            <button
              className="text-button"
              disabled={busy === 'none'}
              onClick={() => action('none', 'test')}
            >
              测试
            </button>
          </div>
        </article>
        {items.map((c) => (
          <article className="channel-card" key={c.name}>
            <div className="channel-card-top">
              <span className={`badge ${c.enabled ? 'sent' : 'disabled'}`}>
                <i />
                {c.enabled ? '已启用' : '已停用'}
              </span>
            </div>
            <h2>{c.name}</h2>
            <p>
              {labels[c.type]}
              {c.has_token ? ' · 专用推送 Token' : ''}
            </p>
            <div className="channel-card-footer">
              <button
                className="text-button"
                disabled={busy === c.name}
                onClick={() => setEditor(c.name)}
              >
                编辑
              </button>
              <button
                className="text-button"
                disabled={busy === c.name || !c.enabled}
                onClick={() => action(c.name, 'test')}
              >
                测试
              </button>
              <button
                className="text-button"
                disabled={busy === c.name}
                onClick={() => action(c.name, 'toggle')}
              >
                {c.enabled ? '停用' : '启用'}
              </button>
              <button
                className="text-button danger"
                disabled={busy === c.name}
                onClick={() => action(c.name, 'delete')}
              >
                删除
              </button>
            </div>
          </article>
        ))}
      </div>
      {!items.length && (
        <div className="panel onboarding">
          <Empty title="添加你的第一个推送渠道">
            选择 Bark、Telegram、飞书等渠道，将消息送到你常用的设备和工作空间。
          </Empty>
          <button className="secondary" onClick={() => setEditor('')}>
            选择渠道类型
          </button>
        </div>
      )}
      {editor !== null && (
        <Editor
          editing={editor}
          onClose={() => setEditor(null)}
          onSave={() => {
            setEditor(null);
            notify('渠道配置已保存');
            void load();
          }}
        />
      )}
    </>
  );
}

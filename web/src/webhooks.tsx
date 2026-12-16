import { useEffect, useState, type FormEvent } from 'react';
import { api, type Channel, type Webhook } from './api';
import { Empty, ErrorNotice, HelpTip, Icon, Modal } from './ui';
import {
  ConditionEditor,
  extractVariableNames,
  parseConditionRules,
  serializeConditionRules,
} from './condition-editor';
import { WebhookPreview } from './webhook-preview';
import './webhooks.css';

interface Credential {
  id: string;
  token?: string;
  path: string;
  auth_required: boolean;
}

const sampleInput = { service: '订单服务', environment: 'production', status: 'success' };
const sampleExtract = {
  service: 'service',
  env: 'environment',
  status_raw: 'status',
  status_text: 'status',
};
const sampleConstruct = { title: '{{service}} 部署通知', description: '{{status_text}}' };
const sampleOutput = { title: '订单服务 部署通知', description: '订单服务 在 production 部署成功' };

function RuleHelp({ kind }: { kind: 'extract' | 'condition' | 'construct' }) {
  const name =
    kind === 'extract' ? '提取规则' : kind === 'condition' ? '条件处理规则' : '消息构造规则';
  return (
    <HelpTip label={`查看${name}示例`} above={kind !== 'extract'} closeLabel="收起示例">
      {kind === 'extract' ? (
        <>
          <strong>从外部请求中取出需要的内容</strong>
          <p>假设向 Webhook 地址 POST 这段 JSON：</p>
          <pre>{JSON.stringify(sampleInput, null, 2)}</pre>
          <p>提取规则左边是自定义变量名，右边是请求 JSON 中的字段路径：</p>
          <pre>{JSON.stringify(sampleExtract, null, 2)}</pre>
          <p>
            需要保留原值并生成显示值时，可以将同一来源提取两次。嵌套字段写 <code>data.message</code>
            ；数组第一项写 <code>commits.0.message</code>。
          </p>
        </>
      ) : kind === 'condition' ? (
        <>
          <strong>按条件改写提取变量</strong>
          <p>
            添加处理规则后，选择“满足全部条件”或“满足任一条件”，再逐项配置判断条件和要修改的变量。
          </p>
          <p>
            比较值既可以是固定值，也可以来自另一个提取变量；支持等于、不等于、列表、包含、开头/结尾、空值和数值大小比较。
          </p>
          <p>
            设置新值时可通过“插入变量”引用 <code>{'{{service}}'}</code>{' '}
            等提取结果。目标变量必须先在提取规则中定义。
          </p>
        </>
      ) : (
        <>
          <strong>用处理后的变量组成最终消息</strong>
          <p>提取和条件处理完成后，可这样填写：</p>
          <pre>{JSON.stringify(sampleConstruct, null, 2)}</pre>
          <p>发送到目标渠道的消息就会是：</p>
          <pre>{JSON.stringify(sampleOutput, null, 2)}</pre>
          <p>
            支持 <code>title</code>、<code>description</code>、<code>content</code>、
            <code>url</code>；其中 <code>description</code> 或 <code>content</code> 至少要有一个。
            <code>{'{{service}}'}</code> 也可写成 <code>$service</code>。
          </p>
          <p>
            需要汇总列表时，先把整个数组提取为变量（例如 <code>{'"items": "checks"'}</code>
            ），再启用列表循环模板：
          </p>
          <pre>
            {JSON.stringify(
              {
                $version: 2,
                content:
                  '{{#each items}}{{@number}}. {{item.name}}：{{item.status}}\n{{else}}暂无检查结果{{/each}}',
              },
              null,
              2,
            )}
          </pre>
          <p>
            字符串列表使用 <code>{'{{item}}'}</code>；序号 <code>{'{{@number}}'}</code> 从 1 开始，
            <code>{'{{@index}}'}</code> 从 0 开始。只支持单层循环，每个数组最多 100 项，总循环最多
            200 次；输出仍受消息字节限制约束。
          </p>
          <ul>
            <li>
              <code>{'{{else}}'}</code>{' '}
              是空数组时的输出，可省略；省略且描述和正文都为空时请求会被拒绝。
            </li>
            <li>
              循环内可继续引用外部变量；外部变量也叫 <code>item</code> 时，用 <code>$item</code>{' '}
              引用它。
            </li>
            <li>不支持嵌套循环、表达式或函数；条件规则不能给循环来源数组赋值。</li>
            <li>
              要输出字面量 <code>{'{{'}</code>，写成 <code>{'\\{{'}</code>（JSON
              字符串中需再转义一次）。<code>null</code> 字段输出为空。
            </li>
            <li>
              输出上限：标题 256、描述 8,192、正文 16,384、URL 2,048 字节，超出会报错而不是截断。
            </li>
          </ul>
        </>
      )}
    </HelpTip>
  );
}

function HookEditor({
  hook,
  channels,
  onClose,
  onSave,
}: {
  hook: Webhook | null;
  channels: Channel[];
  onClose: () => void;
  onSave: (result?: Credential) => void;
}) {
  const [name, setName] = useState(hook?.name || ''),
    [channel, setChannel] = useState(hook?.channel || 'none');
  const [extract, setExtract] = useState(
    hook
      ? JSON.stringify(JSON.parse(hook.extract_rule), null, 2)
      : '{\n  "event": "event",\n  "text": "message"\n}',
  );
  const [condition, setCondition] = useState(() =>
    hook ? parseConditionRules(hook.condition_rule) : [],
  );
  const [construct, setConstruct] = useState(
    hook
      ? JSON.stringify(JSON.parse(hook.construct_rule), null, 2)
      : '{\n  "title": "{{event}}",\n  "description": "{{text}}"\n}',
  );
  const [auth, setAuth] = useState(!!hook?.auth_required),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false);
  const extractVariables = extractVariableNames(extract);
  let listsEnabled = false;
  try {
    listsEnabled = JSON.parse(construct)?.$version === 2;
  } catch {
    /* Keep invalid draft text editable. */
  }
  function toggleLists(enabled: boolean) {
    try {
      const value = JSON.parse(construct);
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error();
      if (enabled) value.$version = 2;
      else delete value.$version;
      setConstruct(JSON.stringify(value, null, 2));
      setError('');
    } catch {
      setError('请先将消息构造规则修正为有效 JSON 对象，再切换模板模式。');
    }
  }
  async function save(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const r = await api<Credential>(
        hook ? `/webhook/${hook.id}` : '/webhook',
        hook ? 'PUT' : 'POST',
        {
          name,
          channel,
          extract_rule: JSON.parse(extract),
          condition_rule: serializeConditionRules(condition),
          construct_rule: JSON.parse(construct),
          auth_required: auth,
        },
      );
      onSave(r.data);
    } catch (e) {
      setError(
        e instanceof SyntaxError ? '提取规则和消息构造规则必须为有效 JSON。' : (e as Error).message,
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal title={hook ? '编辑 Webhook' : '创建 Webhook'} onClose={onClose}>
      <form onSubmit={save}>
        <div className="form-grid">
          <label>
            名称
            <input
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="例如：GitHub 部署通知"
            />
          </label>
          <label>
            目标渠道
            <select value={channel} onChange={(e) => setChannel(e.target.value)}>
              <option value="none">none · 仅保存</option>
              {channels.map((c) => (
                <option key={c.name} value={c.name}>
                  {c.name}
                </option>
              ))}
            </select>
          </label>
        </div>
        <div className="webhook-rule-field">
          <div className="webhook-rule-heading">
            <label htmlFor="hook-extract">提取规则</label>
            <RuleHelp kind="extract" />
          </div>
          <textarea
            id="hook-extract"
            className="code-input"
            rows={5}
            value={extract}
            onChange={(e) => setExtract(e.target.value)}
            aria-describedby="hook-extract-hint"
          />
          <p id="hook-extract-hint" className="webhook-rule-hint">
            左边是给取出的内容起的变量名；右边是外部请求 JSON 中的字段路径。例如{' '}
            <code>"text": "message"</code> 会把请求的 <code>message</code> 字段存为{' '}
            <code>text</code>。嵌套字段用点号，数组用数字下标。
          </p>
        </div>
        <div className="webhook-rule-field">
          <div className="webhook-rule-heading">
            <span className="webhook-rule-label">条件处理规则（可选）</span>
            <RuleHelp kind="condition" />
          </div>
          <ConditionEditor variables={extractVariables} rules={condition} onChange={setCondition} />
          <p className="webhook-rule-hint">
            按顺序执行处理规则；匹配后修改已提取变量，再交给下方消息构造规则。无需处理时保持为空。
          </p>
        </div>
        <div className="webhook-rule-field">
          <div className="webhook-rule-heading">
            <label htmlFor="hook-construct">消息构造规则</label>
            <RuleHelp kind="construct" />
          </div>
          <label className="checkbox">
            <input
              type="checkbox"
              checked={listsEnabled}
              onChange={(event) => toggleLists(event.target.checked)}
            />
            启用列表循环模板
          </label>
          <textarea
            id="hook-construct"
            className="code-input"
            rows={7}
            value={construct}
            onChange={(e) => setConstruct(e.target.value)}
            aria-describedby="hook-construct-hint"
          />
          <p id="hook-construct-hint" className="webhook-rule-hint">
            这里决定最终消息的标题和正文。用 <code>{'{{event}}'}</code> 或 <code>$event</code>{' '}
            插入上方定义的变量；变量名必须与提取规则左边一致。至少填写 <code>description</code> 或{' '}
            <code>content</code>。
          </p>
          {listsEnabled && (
            <p className="webhook-rule-hint">
              用 <code>{'{{#each items}}…{{else}}暂无项目{{/each}}'}</code> 汇总列表，循环内用{' '}
              <code>{'{{item.name}}'}</code> 取字段。空列表可写 else 分支，缺失字段会报错。点击 ?
              查看完整示例，下方可预览实际请求。
            </p>
          )}
        </div>
        <WebhookPreview
          extract={extract}
          construct={construct}
          condition={JSON.stringify(serializeConditionRules(condition))}
        />
        <label className="checkbox">
          <input type="checkbox" checked={auth} onChange={(e) => setAuth(e.target.checked)} />
          启用 Authorization 请求头鉴权
        </label>
        <p className="muted">默认关闭，持有调用地址即可触发。开启后还需携带独立的 Bearer Token。</p>
        <ErrorNotice error={error} />
        <div className="modal-actions">
          <button type="button" className="secondary" onClick={onClose}>
            取消
          </button>
          <button className="primary" disabled={busy}>
            {busy ? '正在保存…' : '保存 Webhook'}
          </button>
        </div>
      </form>
    </Modal>
  );
}
export function Webhooks({ notify }: { notify: (s: string) => void }) {
  const [items, setItems] = useState<Webhook[]>([]),
    [channels, setChannels] = useState<Channel[]>([]),
    [editing, setEditing] = useState<Webhook | null | undefined>(undefined),
    [credential, setCredential] = useState<Credential>(),
    [error, setError] = useState(''),
    [busy, setBusy] = useState('');
  async function load() {
    try {
      const [hooks, list] = await Promise.all([
        api<Webhook[]>('/webhook'),
        api<Channel[]>('/channel'),
      ]);
      setItems(hooks.data);
      setChannels(list.data);
    } catch (e) {
      setError((e as Error).message);
    }
  }
  useEffect(() => {
    void load();
  }, []);
  async function action(hook: Webhook, kind: string) {
    setBusy(hook.id);
    setError('');
    try {
      if (kind === 'delete') {
        if (!confirm('删除此 Webhook？其调用地址将立即失效。')) return;
        await api(`/webhook/${hook.id}`, 'DELETE');
      } else if (kind === 'rotate') {
        if (!confirm('重新生成 Token？原 Token 将立即失效。')) return;
        const r = await api<{ token: string }>(`/webhook/${hook.id}/rotate`, 'POST', {});
        setCredential({
          id: hook.id,
          token: r.data.token,
          path: `/webhook/${hook.id}`,
          auth_required: true,
        });
      } else await api(`/webhook/${hook.id}`, 'PATCH', { enabled: !hook.enabled });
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
          <div className="eyebrow">INCOMING WEBHOOKS</div>
          <h1>
            连接外部事件<span className="title-dot">.</span>
          </h1>
          <p>将第三方 JSON 事件转换为通知，交给指定渠道发送。</p>
        </div>
        <button className="primary" onClick={() => setEditing(null)}>
          <Icon name="plus" />
          创建 Webhook
        </button>
      </div>
      <ErrorNotice error={error} />
      <section className="panel">
        <div className="panel-heading">
          <div>
            <h2>
              入站 Webhook <span className="count">{items.length}</span>
            </h2>
            <p>默认仅凭调用地址触发，也可开启独立 Bearer Token 鉴权</p>
          </div>
        </div>
        {items.length ? (
          <div className="table-wrap">
            <table className="responsive-table webhooks-table" role="table">
              <thead role="rowgroup">
                <tr role="row">
                  <th role="columnheader">名称</th>
                  <th role="columnheader">目标渠道</th>
                  <th role="columnheader">状态</th>
                  <th role="columnheader">鉴权</th>
                  <th role="columnheader">操作</th>
                </tr>
              </thead>
              <tbody role="rowgroup">
                {items.map((h) => (
                  <tr role="row" key={h.id}>
                    <td role="cell" className="record-title">
                      <strong>{h.name}</strong>
                      <small className="mono id-preview">/webhook/{h.id.slice(0, 8)}…</small>
                    </td>
                    <td role="cell" data-label="目标渠道">
                      <span className="channel-tag">{h.channel}</span>
                    </td>
                    <td role="cell" data-label="状态">
                      <span className={`badge ${h.enabled ? 'sent' : 'disabled'}`}>
                        <i />
                        {h.enabled ? '已启用' : '已停用'}
                      </span>
                    </td>
                    <td role="cell" data-label="鉴权">
                      {h.auth_required ? 'Authorization' : '仅调用地址'}
                    </td>
                    <td role="cell" className="row-actions">
                      <button
                        className="text-button"
                        onClick={() =>
                          setCredential({
                            id: h.id,
                            path: `/webhook/${h.id}`,
                            auth_required: !!h.auth_required,
                          })
                        }
                      >
                        调用信息
                      </button>
                      <button className="text-button" onClick={() => setEditing(h)}>
                        编辑
                      </button>
                      <button
                        className="text-button"
                        disabled={busy === h.id}
                        onClick={() => action(h, 'toggle')}
                      >
                        {h.enabled ? '停用' : '启用'}
                      </button>
                      {!!h.auth_required && (
                        <button
                          className="text-button"
                          disabled={busy === h.id}
                          onClick={() => action(h, 'rotate')}
                        >
                          重置 Token
                        </button>
                      )}
                      <button
                        className="text-button danger"
                        disabled={busy === h.id}
                        onClick={() => action(h, 'delete')}
                      >
                        删除
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <Empty title="把外部事件带进来">
            创建一个 Webhook，为监控告警、构建结果或自动化流程添加通知。
          </Empty>
        )}
      </section>
      <div className="tip">
        <Icon name="hook" />
        <p>
          <strong>提取、处理、构造</strong>
          <br />
          支持对象属性、数组下标和声明式条件处理；不执行脚本或复杂 GJSON 查询。
        </p>
      </div>
      {editing !== undefined && (
        <HookEditor
          hook={editing}
          channels={channels}
          onClose={() => setEditing(undefined)}
          onSave={(result) => {
            setEditing(undefined);
            if (result) setCredential(result);
            notify('Webhook 已保存');
            void load();
          }}
        />
      )}
      {credential && (
        <Modal title="Webhook 已准备好" onClose={() => setCredential(undefined)}>
          <div className="notice">
            {credential.auth_required
              ? credential.token
                ? 'Token 仅在此显示一次，请妥善保存。'
                : '已开启 Authorization 鉴权，请使用之前保存的 Token；遗失时可在列表重置。'
              : '无需 Authorization 请求头。持有此调用地址即可触发，请按密钥保管。'}
          </div>
          <label>
            调用地址
            <input
              readOnly
              value={location.origin + credential.path}
              onFocus={(e) => e.target.select()}
            />
          </label>
          {credential.auth_required && credential.token && (
            <label>
              Authorization 请求头
              <textarea
                readOnly
                rows={3}
                value={`Bearer ${credential.token}`}
                onFocus={(e) => e.target.select()}
              />
            </label>
          )}
          <p className="muted">
            支持 POST JSON 或 GET
            查询参数，两者均执行字段提取、条件处理和模板构造，并异步投递到所选渠道。GET
            按顶层字符串字段读取；嵌套对象和列表请使用 POST JSON。
          </p>
          <div className="modal-actions">
            <button className="primary" onClick={() => setCredential(undefined)}>
              已保存，关闭
            </button>
          </div>
        </Modal>
      )}
    </>
  );
}

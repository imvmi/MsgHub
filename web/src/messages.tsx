import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { api, date, labels, type Channel, type MessageDetail, type MessageSummary } from './api';
import { Badge, Empty, ErrorNotice, Icon, Markdown, Modal } from './ui';

function Compose({
  channels,
  onClose,
  onSent,
}: {
  channels: Channel[];
  onClose: () => void;
  onSent: (id: string) => void;
}) {
  const [form, setForm] = useState({
    channel: 'none',
    title: '',
    description: '',
    content: '',
    to: '',
    render_mode: 'markdown',
    async: true,
  });
  const [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  const key = useRef({ fingerprint: '', value: '' });
  const update = (name: string, value: string | boolean) =>
    setForm((f) => ({ ...f, [name]: value }));
  async function send(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError('');
    const fingerprint = JSON.stringify(form);
    if (fingerprint !== key.current.fingerprint)
      key.current = { fingerprint, value: crypto.randomUUID() };
    try {
      const result = await api('/send', 'POST', form, key.current.value);
      onSent(result.uuid!);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal title="发送消息" onClose={onClose}>
      <form onSubmit={send}>
        <div className="form-grid">
          <label>
            推送渠道
            <select value={form.channel} onChange={(e) => update('channel', e.target.value)}>
              <option value="none">仅保存（不向外发送）</option>
              {channels
                .filter((c) => c.enabled)
                .map((c) => (
                  <option key={c.name} value={c.name}>
                    {c.name} · {labels[c.type]}
                  </option>
                ))}
            </select>
          </label>
          <label>
            标题
            <input
              value={form.title}
              maxLength={100}
              placeholder="例如：部署完成"
              onChange={(e) => update('title', e.target.value)}
            />
          </label>
        </div>
        <label>
          简短描述
          <textarea
            rows={2}
            value={form.description}
            placeholder="一句话描述这条通知"
            onChange={(e) => update('description', e.target.value)}
          />
        </label>
        <label>
          消息正文
          <textarea
            rows={6}
            value={form.content}
            placeholder="支持 Markdown；正文和描述至少填写一项"
            onChange={(e) => update('content', e.target.value)}
          />
        </label>
        <div className="form-grid">
          <label>
            指定接收人（选填）
            <input
              value={form.to}
              placeholder="留空使用渠道默认目标"
              onChange={(e) => update('to', e.target.value)}
            />
          </label>
          <label>
            内容格式
            <select
              value={form.render_mode}
              onChange={(e) => update('render_mode', e.target.value)}
            >
              <option value="markdown">Markdown</option>
              <option value="raw">纯文本</option>
              <option value="code">代码块</option>
            </select>
          </label>
        </div>
        <label className="checkbox">
          <input
            type="checkbox"
            checked={form.async}
            onChange={(e) => update('async', e.target.checked)}
          />
          异步发送，失败时自动重试
        </label>
        <ErrorNotice error={error} />
        <div className="modal-actions">
          <button type="button" className="secondary" onClick={onClose}>
            取消
          </button>
          <button className="primary" disabled={busy || (!form.description && !form.content)}>
            <Icon name="send" />
            {busy ? '正在提交…' : '发送消息'}
          </button>
        </div>
      </form>
    </Modal>
  );
}

function Detail({
  id,
  onClose,
  onChange,
  notify,
}: {
  id: string;
  onClose: () => void;
  onChange: () => void;
  notify: (s: string) => void;
}) {
  const [data, setData] = useState<MessageDetail>(),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false),
    [share, setShare] = useState('');
  useEffect(() => {
    let alive = true;
    const load = () =>
      api<MessageDetail>(`/message/${id}`)
        .then((r) => {
          if (alive) setData(r.data);
        })
        .catch((e) => {
          if (alive) setError(e.message);
        });
    void load();
    const interval = setInterval(load, 4000);
    return () => {
      alive = false;
      clearInterval(interval);
    };
  }, [id]);
  async function action(path: string, method = 'POST', body: unknown = {}) {
    setBusy(true);
    setError('');
    try {
      const r = await api<{ path: string }>(path, method, method === 'DELETE' ? undefined : body);
      onChange();
      return r;
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function retry() {
    if (await action(`/message/${id}/retry`)) {
      notify('失败项已重新加入队列；成功项不会重发。');
      try {
        setData((await api<MessageDetail>(`/message/${id}`)).data);
      } catch (e) {
        setError((e as Error).message);
      }
    }
  }
  async function sharing() {
    const r = await action(`/message/${id}/share`);
    if (r) setShare(location.origin + r.data.path);
  }
  return (
    <Modal title="消息详情" onClose={onClose}>
      <ErrorNotice error={error} />
      {data ? (
        <>
          <div className="detail-meta">
            <Badge status={data.status} />
            <span>{date(data.created_at)}</span>
            <code>{data.channel}</code>
          </div>
          <h2 className="message-title">{data.payload.title}</h2>
          <div className="message-body">
            {data.payload.description && (
              <Markdown text={data.payload.description} mode={data.payload.render_mode} />
            )}
            <Markdown text={data.payload.content} mode={data.payload.render_mode} />
          </div>
          <h3>投递记录</h3>
          <div className="deliveries">
            {data.deliveries.map((d) => (
              <div key={d.id}>
                <div>
                  <strong>{d.channel_name}</strong>
                  <small>
                    {d.target || '默认接收人'} · 已尝试 {d.attempts} 次
                  </small>
                </div>
                <Badge status={d.status} />
                {d.error && <p className="delivery-error">{d.error}</p>}
              </div>
            ))}
          </div>
          <div className="share-controls">
            <button className="secondary" disabled={busy} onClick={sharing}>
              创建 24 小时分享链接
            </button>
            <button
              className="text-button"
              disabled={busy}
              onClick={async () => {
                if (await action(`/message/${id}/share`, 'DELETE')) {
                  setShare('');
                  notify('分享已撤销');
                }
              }}
            >
              撤销分享
            </button>
          </div>
          {share && (
            <div className="share-result">
              <label>
                持有链接的人可查看正文
                <input readOnly value={share} onFocus={(e) => e.target.select()} />
              </label>
              <a href={share} target="_blank" rel="noreferrer">
                打开分享页 ↗
              </a>
            </div>
          )}
          <div className="modal-actions">
            <button
              className="danger text-button"
              disabled={busy || [1, 4].includes(data.status)}
              onClick={async () => {
                if (
                  confirm('删除这条消息及其投递记录？') &&
                  (await action(`/message/${id}`, 'DELETE'))
                ) {
                  notify('消息已删除');
                  onClose();
                }
              }}
            >
              删除消息
            </button>
            <div className="spacer" />
            {data.status === 3 && (
              <button className="primary" disabled={busy} onClick={retry}>
                <Icon name="refresh" />
                仅重发失败项
              </button>
            )}
            <button className="secondary" onClick={onClose}>
              关闭
            </button>
          </div>
        </>
      ) : (
        <p className="muted">正在加载…</p>
      )}
    </Modal>
  );
}

export function Messages({ notify }: { notify: (s: string) => void }) {
  const [messages, setMessages] = useState<MessageSummary[]>([]),
    [channels, setChannels] = useState<Channel[]>([]),
    [total, setTotal] = useState(0),
    [stats, setStats] = useState<Record<string, number>>({});
  const [q, setQ] = useState(''),
    [query, setQuery] = useState(''),
    [status, setStatus] = useState(''),
    [page, setPage] = useState(0),
    [error, setError] = useState(''),
    [loading, setLoading] = useState(true),
    [compose, setCompose] = useState(false),
    [detail, setDetail] = useState(''),
    [deleting, setDeleting] = useState(false),
    [selected, setSelected] = useState<string[]>([]);
  const sequence = useRef(0),
    selectAllRef = useRef<HTMLInputElement>(null);
  const load = useCallback(async () => {
    const seq = ++sequence.current;
    try {
      const [rows, overview, list] = await Promise.all([
        api<MessageSummary[]>(`/message?p=${page}&q=${encodeURIComponent(query)}&status=${status}`),
        api<{ statuses: { status: number; n: number }[] }>('/overview'),
        api<Channel[]>('/channel'),
      ]);
      if (seq !== sequence.current) return;
      const nextTotal = rows.total || 0;
      setTotal(nextTotal);
      setStats(Object.fromEntries(overview.data.statuses.map((s) => [s.status, s.n])));
      setChannels(list.data);
      setError('');
      if (page > 0 && page * 20 >= nextTotal) {
        setPage(Math.max(0, Math.ceil(nextTotal / 20) - 1));
        return;
      }
      setMessages(rows.data);
      setSelected((current) =>
        current.filter((id) => rows.data.some((m) => m.id === id && ![1, 4].includes(m.status))),
      );
    } catch (e) {
      if (seq === sequence.current) setError((e as Error).message);
    } finally {
      if (seq === sequence.current) setLoading(false);
    }
  }, [page, query, status]);
  useEffect(() => {
    setSelected([]);
    setLoading(true);
    void load();
    const id = setInterval(load, 5000);
    return () => {
      // A plain counter, not a DOM node: bumping it on cleanup drops stale responses.
      // eslint-disable-next-line react-hooks/exhaustive-deps
      sequence.current++;
      clearInterval(id);
    };
  }, [load]);
  const deletable = messages.filter((m) => ![1, 4].includes(m.status)),
    allSelected = deletable.length > 0 && deletable.every((m) => selected.includes(m.id));
  useEffect(() => {
    if (selectAllRef.current)
      selectAllRef.current.indeterminate = selected.length > 0 && !allSelected;
  }, [selected, allSelected]);
  const pageCount = Math.max(1, Math.ceil(total / 20)),
    firstPage = Math.max(0, Math.min(page - 1, pageCount - 3));
  const pageNumbers = Array.from({ length: Math.min(3, pageCount) }, (_, i) => firstPage + i);
  async function reloadAfterDelete(count: number) {
    const lastPage = Math.max(0, Math.ceil(Math.max(0, total - count) / 20) - 1);
    if (page > lastPage) setPage(lastPage);
    else await load();
  }
  async function removeMany(ids: string[]) {
    const target = `选中的 ${ids.length} 条消息`;
    if (!ids.length || !confirm(`删除${target}及其投递记录？此操作无法撤销。`)) return;
    setDeleting(true);
    setError('');
    try {
      const result = await api<{ deleted: number }>('/message', 'DELETE', { ids });
      setSelected([]);
      notify(`已删除 ${result.data.deleted} 条消息`);
      if (detail && ids.includes(detail)) setDetail('');
      await reloadAfterDelete(result.data.deleted);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setDeleting(false);
    }
  }
  return (
    <>
      <div className="page-heading">
        <div>
          <div className="eyebrow">MESSAGE CENTER</div>
          <h1>
            消息中心<span className="title-dot">.</span>
          </h1>
          <p>每一次发送，每一个结果，都清晰可见。</p>
        </div>
        <button className="primary" onClick={() => setCompose(true)}>
          <Icon name="plus" />
          发送消息
        </button>
      </div>
      <div className="stats">
        <div>
          <span>累计消息</span>
          <strong>{Object.values(stats).reduce((n, v) => n + v, 0)}</strong>
          <small>所有渠道的消息记录</small>
        </div>
        <div>
          <span>发送成功</span>
          <strong className="green">{stats['2'] || 0}</strong>
          <small>全部子渠道投递完成</small>
        </div>
        <div>
          <span>等待处理</span>
          <strong>{(stats['1'] || 0) + (stats['4'] || 0)}</strong>
          <small>队列将自动处理</small>
        </div>
        <div>
          <span>需要关注</span>
          <strong className={stats['3'] ? 'red' : ''}>{stats['3'] || 0}</strong>
          <small>存在失败的投递项</small>
        </div>
      </div>
      <ErrorNotice error={error} />
      <section className="panel">
        <div className="panel-heading">
          <div>
            <h2>
              消息记录 <span className="count">{total}</span>
            </h2>
            <p>最近的消息与投递状态</p>
          </div>
          <div className="panel-actions">
            <button
              className="text-button danger"
              disabled={!selected.length || deleting}
              onClick={() => void removeMany(selected)}
            >
              {deleting ? '正在删除…' : `批量删除${selected.length ? ` (${selected.length})` : ''}`}
            </button>
            <button
              className="icon-button"
              aria-label="刷新消息"
              disabled={deleting}
              onClick={load}
            >
              <Icon name="refresh" />
            </button>
          </div>
        </div>
        <div className="toolbar">
          <form
            className="search"
            onSubmit={(e) => {
              e.preventDefault();
              setQuery(q);
              setPage(0);
            }}
          >
            <Icon name="search" />
            <input
              aria-label="搜索消息"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="搜索标题或消息内容…"
            />
            <button type="submit">搜索</button>
          </form>
          <select
            aria-label="筛选消息状态"
            value={status}
            onChange={(e) => {
              setStatus(e.target.value);
              setPage(0);
            }}
          >
            <option value="">全部状态</option>
            <option value="1">等待发送</option>
            <option value="2">发送成功</option>
            <option value="4">队列处理中</option>
            <option value="3">发送失败</option>
          </select>
        </div>
        {loading ? (
          <div className="empty">正在加载消息…</div>
        ) : messages.length ? (
          <div className="table-wrap">
            <table className="responsive-table messages-table" role="table">
              <thead role="rowgroup">
                <tr role="row">
                  <th role="columnheader" className="selection-cell">
                    <label className="selection-control">
                      <input
                        ref={selectAllRef}
                        className="row-select"
                        type="checkbox"
                        aria-label="全选当前页可删除消息"
                        checked={allSelected}
                        disabled={!deletable.length || deleting}
                        onChange={() => setSelected(allSelected ? [] : deletable.map((m) => m.id))}
                      />
                      <span className="mobile-selection-label">全选可删除消息</span>
                    </label>
                  </th>
                  <th role="columnheader">消息</th>
                  <th role="columnheader">推送渠道</th>
                  <th role="columnheader">状态</th>
                  <th role="columnheader">发送时间</th>
                  <th role="columnheader">操作</th>
                </tr>
              </thead>
              <tbody role="rowgroup">
                {messages.map((m) => {
                  const locked = [1, 4].includes(m.status);
                  return (
                    <tr role="row" key={m.id}>
                      <td role="cell" className="selection-cell">
                        <label className="selection-control">
                          <input
                            className="row-select"
                            type="checkbox"
                            aria-label={`选择消息 ${m.title || m.id.slice(0, 8)}`}
                            checked={selected.includes(m.id)}
                            disabled={locked || deleting}
                            title={locked ? '消息仍在处理中，暂不能删除' : '选择消息'}
                            onChange={() =>
                              setSelected((current) =>
                                current.includes(m.id)
                                  ? current.filter((id) => id !== m.id)
                                  : [...current, m.id],
                              )
                            }
                          />
                        </label>
                      </td>
                      <td role="cell" className="record-title">
                        <button className="message-link" onClick={() => setDetail(m.id)}>
                          {m.title}
                        </button>
                        <small className="mono id-preview">
                          {m.id.slice(0, 8)} · {m.async ? '异步' : '同步'}
                        </small>
                      </td>
                      <td role="cell" data-label="推送渠道">
                        <span className="channel-tag">{m.channel}</span>
                      </td>
                      <td role="cell" data-label="状态">
                        <Badge status={m.status} />
                      </td>
                      <td role="cell" data-label="发送时间" className="date-cell">
                        {date(m.created_at)}
                      </td>
                      <td role="cell" className="row-actions">
                        <button
                          className="text-button"
                          disabled={deleting}
                          onClick={() => setDetail(m.id)}
                        >
                          查看详情 <span>↗</span>
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <Empty title={query || status ? '没有匹配的消息' : '还没有消息'}>
            {query || status
              ? '试试调整搜索词或状态筛选。'
              : '点击“发送消息”创建第一条通知，也可以先前往推送渠道完成配置。'}
          </Empty>
        )}
        <div className="pagination">
          <span>
            共 {total} 条记录 · 第 {page + 1} / {pageCount} 页
          </span>
          <div>
            <button
              className="secondary small pagination-edge"
              disabled={page === 0}
              onClick={() => setPage(0)}
            >
              首页
            </button>
            <button
              className="secondary small"
              disabled={page === 0}
              onClick={() => setPage((p) => p - 1)}
            >
              上一页
            </button>
            <span className="pagination-pages">
              {pageNumbers.map((index) => (
                <button
                  key={index}
                  className={`secondary small${index === page ? ' active' : ''}`}
                  aria-label={`第 ${index + 1} 页`}
                  aria-current={index === page ? 'page' : undefined}
                  onClick={() => setPage(index)}
                >
                  {index + 1}
                </button>
              ))}
            </span>
            <button
              className="secondary small"
              disabled={page >= pageCount - 1}
              onClick={() => setPage((p) => p + 1)}
            >
              下一页
            </button>
            <button
              className="secondary small pagination-edge"
              disabled={page >= pageCount - 1}
              onClick={() => setPage(pageCount - 1)}
            >
              末页
            </button>
          </div>
        </div>
      </section>
      <div className="tip">
        <Icon name="send" />
        <p>
          <strong>连接你的脚本和服务</strong>
          <br />
          通过推送 API 或 Webhook 接入现有系统，消息会自动出现在这里。
        </p>
        <a href="#webhooks">配置 Webhook →</a>
      </div>
      {compose && (
        <Compose
          channels={channels}
          onClose={() => setCompose(false)}
          onSent={(id) => {
            setCompose(false);
            setDetail(id);
            notify('消息已提交，可在详情中查看投递结果。');
            void load();
          }}
        />
      )}
      {detail && (
        <Detail id={detail} onClose={() => setDetail('')} onChange={load} notify={notify} />
      )}
    </>
  );
}

import { useEffect, useState, type FormEvent } from 'react';
import { AccountSettings } from './account';
import { api, type Channel } from './api';
import { ErrorNotice } from './ui';

interface Preferences {
  retention_days: number;
  default_channel: string;
}

function DefaultChannel({ notify }: { notify: (s: string) => void }) {
  const [value, setValue] = useState('none'),
    [channels, setChannels] = useState<Channel[]>([]),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false);
  useEffect(() => {
    Promise.all([api<Preferences>('/settings'), api<Channel[]>('/channel')])
      .then(([settings, list]) => {
        setValue(settings.data.default_channel);
        setChannels(list.data);
      })
      .catch((e) => setError(e.message));
  }, []);
  async function save(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      await api('/settings', 'PUT', { default_channel: value });
      notify('默认渠道已保存');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="panel settings-panel">
      <div className="panel-heading">
        <div>
          <h2>默认推送渠道</h2>
          <p>推送请求没有指定 channel 时使用此渠道。</p>
        </div>
      </div>
      <form onSubmit={save}>
        <label>
          默认渠道
          <select value={value} onChange={(e) => setValue(e.target.value)}>
            <option value="none">none（仅保存，不对外发送）</option>
            {channels
              .filter((c) => c.name !== 'none')
              .map((c) => (
                <option key={c.name} value={c.name}>
                  {c.name}（{c.type}
                  {c.enabled ? '' : '，已停用'}）
                </option>
              ))}
          </select>
          <small>被设为默认的渠道需要先更换默认渠道才能删除。</small>
        </label>
        <ErrorNotice error={error} />
        <button className="primary" disabled={busy}>
          {busy ? '正在保存…' : '保存默认渠道'}
        </button>
      </form>
    </section>
  );
}

export function Settings({
  notify,
  onLogout,
}: {
  notify: (s: string) => void;
  onLogout: () => void;
}) {
  const [days, setDays] = useState(0),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false);
  useEffect(() => {
    api<Preferences>('/settings')
      .then((r) => setDays(r.data.retention_days))
      .catch((e) => setError(e.message));
  }, []);
  async function save(e: FormEvent) {
    e.preventDefault();
    if (
      days > 0 &&
      !confirm(`定时清理 ${days} 天以前已结束的消息。删除后无法通过本服务恢复，是否保存？`)
    )
      return;
    setBusy(true);
    setError('');
    try {
      await api('/settings', 'PUT', { retention_days: days });
      notify('保留策略已保存');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <div className="page-heading">
        <div>
          <div className="eyebrow">PREFERENCES</div>
          <h1>
            工作台设置<span className="title-dot">.</span>
          </h1>
          <p>让消息记录按你的节奏保留。</p>
        </div>
      </div>
      <AccountSettings notify={notify} onLogout={onLogout} />
      <DefaultChannel notify={notify} />
      <section className="panel settings-panel">
        <div className="panel-heading">
          <div>
            <h2>消息保留策略</h2>
            <p>仅清理已结束的消息；等待发送和处理中的消息会继续保留。</p>
          </div>
        </div>
        <form onSubmit={save}>
          <label>
            保留天数
            <input
              type="number"
              min={0}
              max={3650}
              required
              value={days}
              onChange={(e) => setDays(Number(e.target.value))}
            />
            <small>0 表示永久保留。设置后由定时任务每 5 分钟分批清理。</small>
          </label>
          <ErrorNotice error={error} />
          <button className="primary" disabled={busy}>
            {busy ? '正在保存…' : '保存设置'}
          </button>
        </form>
      </section>
      <section className="panel settings-panel">
        <div className="panel-heading">
          <div>
            <h2>关于星驿</h2>
            <p>MsgHub · 多用户消息推送服务</p>
          </div>
        </div>
        <div className="settings-copy">
          <p>支持 16 种渠道类型、Webhook 字段映射、消息分享与失败重试。</p>
          <p>
            管理员可创建用户，各用户的渠道、消息和 Webhook 相互隔离。推送鉴权在本页配置，默认关闭。
          </p>
        </div>
      </section>
    </>
  );
}

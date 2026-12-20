import { useEffect, useState, type FormEvent } from 'react';
import { AccountSettings } from './account';
import { Guide } from './guide';
import { api, type Account, type Channel, type Settings as Preferences } from './api';
import { getThemePreference, setThemePreference, type ThemePreference } from './theme';
import { ErrorNotice } from './ui';
import { Users } from './users';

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

function Appearance() {
  const [theme, setTheme] = useState<ThemePreference>(getThemePreference);
  function change(value: ThemePreference) {
    setTheme(value);
    setThemePreference(value);
  }
  return (
    <section className="panel settings-panel">
      <div className="panel-heading">
        <div>
          <h2>外观</h2>
          <p>选择日间或夜间模式，修改后立即生效。</p>
        </div>
      </div>
      <form onSubmit={(e) => e.preventDefault()}>
        <label>
          主题
          <select value={theme} onChange={(e) => change(e.target.value as ThemePreference)}>
            <option value="system">跟随系统</option>
            <option value="light">日间模式</option>
            <option value="dark">夜间模式</option>
          </select>
          <small>跟随系统时会随设备的深色模式设置自动切换。此设置仅保存在当前浏览器。</small>
        </label>
      </form>
    </section>
  );
}

const tabs = [
  ['general', '常规'],
  ['users', '用户管理'],
  ['guide', '指南'],
] as const;

export function Settings({
  account,
  tab,
  notify,
  onLogout,
}: {
  account: Account;
  tab: string;
  notify: (s: string) => void;
  onLogout: () => void;
}) {
  const available = tabs.filter(([id]) => id !== 'users' || account.role !== 'user'),
    active = available.some(([id]) => id === tab) ? tab : 'general';
  return (
    <>
      <div className="page-heading">
        <div>
          <h1>设置</h1>
        </div>
      </div>
      {available.length > 1 && (
        <div className="tabs" role="tablist" aria-label="设置分类">
          {available.map(([id, label]) => (
            <a
              key={id}
              role="tab"
              id={`settings-tab-${id}`}
              aria-selected={active === id}
              aria-controls="settings-tabpanel"
              className={active === id ? 'active' : ''}
              href={id === 'general' ? '#settings' : `#settings/${id}`}
            >
              {label}
            </a>
          ))}
        </div>
      )}
      <div
        id="settings-tabpanel"
        role={available.length > 1 ? 'tabpanel' : undefined}
        aria-labelledby={available.length > 1 ? `settings-tab-${active}` : undefined}
      >
        {active === 'users' ? (
          <Users current={account} notify={notify} />
        ) : active === 'guide' ? (
          <Guide account={account} />
        ) : (
          <GeneralSettings notify={notify} onLogout={onLogout} />
        )}
      </div>
    </>
  );
}

function GeneralSettings({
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
      <AccountSettings notify={notify} onLogout={onLogout} />
      <Appearance />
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
    </>
  );
}

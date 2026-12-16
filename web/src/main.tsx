import { StrictMode, useCallback, useEffect, useState, type FormEvent } from 'react';
import { createRoot } from 'react-dom/client';
import { api, date, type Account } from './api';
import { ErrorNotice, Icon, Markdown } from './ui';
import { Messages } from './messages';
import { Channels } from './channels';
import { Webhooks } from './webhooks';
import { Users } from './users';
import { Settings } from './settings';
import { Guide } from './guide';
import { Navigation } from './navigation';
import './styles.css';
import './mobile.css';
import { version } from '../../package.json';

function Login({ onLogin }: { onLogin: () => void }) {
  const [username, setUsername] = useState(''),
    [password, setPassword] = useState(''),
    [challenge, setChallenge] = useState(''),
    [totp, setTotp] = useState('');
  const [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  async function login(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      const result = await api<{ totp_required?: boolean; challenge?: string }>(
        '/session',
        'POST',
        challenge ? { challenge, totp } : { username, password },
      );
      if (result.data.totp_required && result.data.challenge) {
        setChallenge(result.data.challenge);
        setPassword('');
        setTotp('');
      } else onLogin();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  function back() {
    setChallenge('');
    setTotp('');
    setError('');
  }
  return (
    <main className="login">
      <section className="login-form">
        <span className="login-mark">
          <Icon name="send" />
        </span>
        <h1 className="login-title">星驿</h1>
        {challenge ? (
          <form onSubmit={login}>
            <p className="login-hint">请输入身份验证器中的 6 位验证码</p>
            <label>
              验证码
              <input
                required
                autoFocus
                inputMode="numeric"
                autoComplete="one-time-code"
                pattern="[0-9]{6}"
                maxLength={6}
                placeholder="000000"
                value={totp}
                onChange={(e) => setTotp(e.target.value.replace(/\D/g, '').slice(0, 6))}
              />
            </label>
            <ErrorNotice error={error} />
            <div className="login-actions">
              <button type="button" className="secondary" disabled={busy} onClick={back}>
                返回
              </button>
              <button className="primary" disabled={busy || totp.length !== 6}>
                {busy ? '验证中…' : '验证并登录'}
              </button>
            </div>
          </form>
        ) : (
          <form onSubmit={login}>
            <label>
              用户名
              <input
                required
                autoComplete="username"
                placeholder="输入用户名"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
              />
            </label>
            <label>
              密码
              <input
                required
                type="password"
                autoComplete="current-password"
                placeholder="输入密码"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
            </label>
            <ErrorNotice error={error} />
            <button className="primary full" disabled={busy}>
              {busy ? '登录中…' : '登录'}
            </button>
          </form>
        )}
      </section>
    </main>
  );
}
function Shared() {
  const [data, setData] = useState<{
      title: string;
      description: string;
      content: string;
      render_mode: string;
      created_at: number;
    }>(),
    [error, setError] = useState('');
  useEffect(() => {
    const token = location.pathname.split('/').pop();
    api<NonNullable<typeof data>>(`/shared/${encodeURIComponent(token || '')}`)
      .then((r) => setData(r.data))
      .catch((e) => setError(e.message));
  }, []);
  return (
    <main className="shared">
      <div className="brand">
        <span>
          <Icon name="send" />
        </span>
        星驿 <small>共享消息</small>
      </div>
      <ErrorNotice error={error} />
      {data ? (
        <article className="panel shared-article">
          <div className="eyebrow">{date(data.created_at)}</div>
          <h1>{data.title}</h1>
          {data.description && <Markdown text={data.description} mode={data.render_mode} />}
          <Markdown text={data.content} mode={data.render_mode} />
        </article>
      ) : (
        !error && <p>加载消息中…</p>
      )}
    </main>
  );
}
function App() {
  const [user, setUser] = useState<Account | null>(null),
    [ready, setReady] = useState(false),
    [view, setView] = useState(location.hash.slice(1) || 'messages'),
    [notice, setNotice] = useState('');
  const check = useCallback(() => {
    api<Account>('/session')
      .then((r) => setUser(r.data))
      .catch(() => setUser(null))
      .finally(() => setReady(true));
  }, []);
  useEffect(() => {
    check();
    const expire = () => {
      setUser(null);
      setNotice('');
    };
    window.addEventListener('session-expired', expire);
    return () => window.removeEventListener('session-expired', expire);
  }, [check]);
  useEffect(() => {
    const onHash = () => setView(location.hash.slice(1) || 'messages');
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);
  useEffect(() => {
    if (!notice) return;
    const id = setTimeout(() => setNotice(''), 5000);
    return () => clearTimeout(id);
  }, [notice]);
  if (!ready) return <div className="loading">正在连接工作台…</div>;
  if (!user) return <Login onLogin={check} />;
  const nav = [
    ['messages', 'home', '消息中心'],
    ['channels', 'channel', '推送渠道'],
    ['webhooks', 'hook', 'Webhook'],
    ['guide', 'book', '使用指南'],
    ['settings', 'settings', '设置'],
    ...(user.role !== 'user' ? [['users', 'users', '用户管理']] : []),
  ];
  const title = nav.find((n) => n[0] === view)?.[2] || '消息中心';
  async function logout() {
    try {
      await api('/session', 'DELETE');
      setUser(null);
    } catch (e) {
      setNotice((e as Error).message);
    }
  }
  return (
    <div className="workspace">
      <Navigation user={user} view={view} items={nav} onLogout={logout} />
      <div className="main-area">
        <header className="topbar">
          <div>
            工作台 <span>/</span> <strong>{title}</strong>
          </div>
          <span className="online">
            <i /> 服务已连接
          </span>
        </header>
        <main className="content">
          {notice && (
            <div className="toast" role="status">
              <Icon name="check" />
              {notice}
            </div>
          )}
          {view === 'users' && user.role !== 'user' ? (
            <Users current={user} notify={setNotice} />
          ) : view === 'channels' ? (
            <Channels notify={setNotice} />
          ) : view === 'webhooks' ? (
            <Webhooks notify={setNotice} />
          ) : view === 'guide' ? (
            <Guide account={user} />
          ) : view === 'settings' ? (
            <Settings notify={setNotice} onLogout={() => setUser(null)} />
          ) : (
            <Messages notify={setNotice} />
          )}
        </main>
        <footer>
          星驿 <span>让每条消息有迹可循。</span>
          <small>v{version} · 多用户工作台</small>
        </footer>
      </div>
    </div>
  );
}
createRoot(document.getElementById('root')!).render(
  <StrictMode>{location.pathname.startsWith('/share/') ? <Shared /> : <App />}</StrictMode>,
);

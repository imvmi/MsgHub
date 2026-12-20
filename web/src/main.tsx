import { StrictMode, useCallback, useEffect, useState, type FormEvent } from 'react';
import { createRoot } from 'react-dom/client';
import { api, date, type Account } from './api';
import { ErrorNotice, Icon, Logo, Markdown } from './ui';
import { Messages } from './messages';
import { Channels } from './channels';
import { Webhooks } from './webhooks';
import { Settings } from './settings';
import { Navigation } from './navigation';
import './styles.css';
import './mobile.css';
import { initTheme } from './theme';

function OtpInput({
  value,
  onChange,
  disabled,
}: {
  value: string;
  onChange: (value: string) => void;
  disabled: boolean;
}) {
  const [focused, setFocused] = useState(false);
  return (
    <div className={`otp${focused ? ' focused' : ''}`}>
      <input
        required
        autoFocus
        aria-label="验证码"
        inputMode="numeric"
        autoComplete="one-time-code"
        pattern="[0-9]{6}"
        maxLength={6}
        spellCheck={false}
        disabled={disabled}
        value={value}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        onChange={(e) => onChange(e.target.value.replace(/\D/g, '').slice(0, 6))}
      />
      <div className="otp-cells" aria-hidden="true">
        {Array.from({ length: 6 }, (_, i) => (
          <span
            key={i}
            className={[
              'otp-cell',
              value[i] ? 'filled' : '',
              focused && i === value.length ? 'active' : '',
            ]
              .filter(Boolean)
              .join(' ')}
          >
            {value[i] || ''}
          </span>
        ))}
      </div>
    </div>
  );
}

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
          <Logo />
        </span>
        <h1 className="login-title">星驿</h1>
        {challenge ? (
          <form onSubmit={login}>
            <div className="otp-intro">
              <h2>
                <Icon name="lock" />
                两步验证
              </h2>
              <p>请输入身份验证器中的 6 位验证码</p>
            </div>
            <OtpInput value={totp} onChange={setTotp} disabled={busy} />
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
          <Logo />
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
    const onHash = () => {
      // Keep old links to the former standalone user management and guide pages working.
      if (location.hash === '#users') history.replaceState(null, '', '#settings/users');
      if (location.hash === '#guide') history.replaceState(null, '', '#settings/guide');
      setView(location.hash.slice(1) || 'messages');
    };
    onHash();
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
    ['messages', 'home', '消息'],
    ['channels', 'channel', '渠道'],
    ['webhooks', 'hook', '回调'],
    ['settings', 'settings', '设置'],
  ];
  const [page, tab = ''] = view.split('/');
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
      <Navigation user={user} view={page} items={nav} onLogout={logout} />
      <div className="main-area">
        <main className="content">
          {notice && (
            <div className="toast" role="status">
              <Icon name="check" />
              {notice}
            </div>
          )}
          {view === 'channels' ? (
            <Channels notify={setNotice} />
          ) : view === 'webhooks' ? (
            <Webhooks notify={setNotice} />
          ) : page === 'settings' ? (
            <Settings account={user} tab={tab} notify={setNotice} onLogout={() => setUser(null)} />
          ) : (
            <Messages notify={setNotice} />
          )}
        </main>
      </div>
    </div>
  );
}
initTheme();

createRoot(document.getElementById('root')!).render(
  <StrictMode>{location.pathname.startsWith('/share/') ? <Shared /> : <App />}</StrictMode>,
);

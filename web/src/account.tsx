import { useEffect, useState, type FormEvent } from 'react';
import { api, type Account } from './api';
import { ErrorNotice } from './ui';
interface Profile extends Account {
  has_password: boolean;
  has_push_token: boolean;
  push_auth_required: boolean;
  push_path: string;
}
export function AccountSettings({
  notify,
  onLogout,
}: {
  notify: (s: string) => void;
  onLogout: () => void;
}) {
  const [profile, setProfile] = useState<Profile>(),
    [display, setDisplay] = useState(''),
    [current, setCurrent] = useState(''),
    [password, setPassword] = useState(''),
    [confirmPassword, setConfirmPassword] = useState(''),
    [token, setToken] = useState('');
  const [error, setError] = useState(''),
    [busy, setBusy] = useState(false);
  const [pushAuth, setPushAuth] = useState(false),
    [customToken, setCustomToken] = useState('');
  useEffect(() => {
    api<Profile>('/user/self')
      .then((r) => {
        setProfile(r.data);
        setDisplay(r.data.display_name);
        setPushAuth(r.data.push_auth_required);
      })
      .catch((e) => setError(e.message));
  }, []);
  async function save(e: FormEvent) {
    e.preventDefault();
    setError('');
    if (password !== confirmPassword) {
      setError('两次输入的密码不一致');
      return;
    }
    setBusy(true);
    try {
      await api('/user/self', 'PUT', {
        display_name: display,
        ...(password ? { current_password: current, password } : {}),
      });
      if (password) {
        await api('/session', 'DELETE');
        onLogout();
      } else notify('个人资料已保存');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function rotate() {
    if (
      profile?.has_push_token &&
      !confirm('生成新的推送 Token？旧 Token 将立即失效，请同步更新调用脚本。')
    )
      return;
    setBusy(true);
    setError('');
    try {
      const r = await api<{ token: string }>('/user/self/token', 'POST', {});
      setToken(r.data.token);
      setPushAuth(true);
      setCustomToken('');
      setProfile((p) => (p ? { ...p, has_push_token: true, push_auth_required: true } : p));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function savePush() {
    setBusy(true);
    setError('');
    try {
      const r = await api<{ push_auth_required: boolean; has_push_token: boolean; token?: string }>(
        '/user/self/push-auth',
        'PUT',
        { enabled: pushAuth, ...(customToken ? { token: customToken } : {}) },
      );
      setToken(r.data.token || '');
      setCustomToken('');
      setProfile((p) => (p ? { ...p, ...r.data } : p));
      notify('推送鉴权设置已保存');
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
          <h2>账号与推送令牌</h2>
          <p>{profile?.username} · 登录信息和个人脚本接入</p>
        </div>
      </div>
      <form onSubmit={save}>
        <label>
          显示名称
          <input required value={display} onChange={(e) => setDisplay(e.target.value)} />
        </label>
        {profile?.has_password && (
          <label>
            当前密码
            <input
              type="password"
              autoComplete="current-password"
              value={current}
              onChange={(e) => setCurrent(e.target.value)}
            />
          </label>
        )}
        <div className="form-grid">
          <label>
            新密码（选填）
            <input
              type="password"
              minLength={8}
              autoComplete="new-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="至少 8 个字符"
            />
          </label>
          <label>
            确认新密码
            <input
              type="password"
              autoComplete="new-password"
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
            />
          </label>
        </div>
        <p className="muted">
          修改密码后需重新登录。
          {profile?.role === 'owner' && !profile.has_password
            ? '设置密码后，也可以使用当前用户名登录。'
            : ''}
        </p>
        <ErrorNotice error={error} />
        <button className="primary" disabled={busy || !profile}>
          {busy ? '正在保存…' : '保存账号设置'}
        </button>
        <hr />
        <label>
          推送地址
          <input
            readOnly
            value={profile ? location.origin + profile.push_path : ''}
            onFocus={(e) => e.target.select()}
          />
        </label>
        <label className="checkbox">
          <input
            type="checkbox"
            checked={pushAuth}
            onChange={(e) => setPushAuth(e.target.checked)}
          />
          启用推送 Token 鉴权
        </label>
        <p className="muted">
          默认关闭，直接调用推送地址即可发送。单独配置了渠道 Token
          的渠道仍需鉴权。关闭时清除账号推送 Token。
        </p>
        {pushAuth && (
          <label>
            推送 Token（选填）
            <input
              type="password"
              autoComplete="new-password"
              maxLength={512}
              value={customToken}
              onChange={(e) => setCustomToken(e.target.value)}
              placeholder={profile?.has_push_token ? '留空保留已有 Token' : '留空自动生成 Token'}
            />
          </label>
        )}
        <button type="button" className="primary" disabled={busy || !profile} onClick={savePush}>
          保存推送设置
        </button>
        {pushAuth && (
          <button type="button" className="secondary" disabled={busy || !profile} onClick={rotate}>
            {profile?.has_push_token ? '重新生成推送 Token' : '生成推送 Token'}
          </button>
        )}
        {pushAuth && (
          <p className="muted">
            开启后通过 Authorization: Bearer 请求头携带 Token；新 Token 仅展示一次。
          </p>
        )}
        {token && (
          <label>
            新推送 Token
            <textarea readOnly value={token} rows={3} onFocus={(e) => e.target.select()} />
            <small>请保存此 Token，离开页面后不会再次显示。</small>
          </label>
        )}
      </form>
    </section>
  );
}

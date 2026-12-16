import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { api, date, type Account } from './api';
import { Empty, ErrorNotice, Icon, Modal } from './ui';

interface User extends Account {
  enabled: boolean;
  created_at: number;
  updated_at: number;
}
const roleLabel = (role: string) =>
  ({ owner: '超级管理员', admin: '管理员', user: '普通用户' })[role] || role;
function Editor({
  user,
  owner,
  onClose,
  onSave,
}: {
  user: User | null;
  owner: boolean;
  onClose: () => void;
  onSave: () => void;
}) {
  const [username, setUsername] = useState(user?.username || ''),
    [display, setDisplay] = useState(user?.display_name || ''),
    [role, setRole] = useState<string>(user?.role || 'user'),
    [password, setPassword] = useState('');
  const [error, setError] = useState(''),
    [busy, setBusy] = useState(false);
  async function save(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      await api(user ? `/user/${user.id}` : '/user', user ? 'PATCH' : 'POST', {
        username,
        display_name: display || username,
        role,
        ...(password ? { password } : {}),
      });
      onSave();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal title={user ? '编辑用户' : '创建新用户'} onClose={onClose}>
      <form onSubmit={save}>
        <div className="form-grid">
          <label>
            用户名
            <input
              required
              disabled={!!user}
              pattern="[a-zA-Z0-9_-]{1,32}"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder="用于登录和推送地址"
            />
            <small>1–32 位字母、数字、下划线或短横线，创建后不可修改。</small>
          </label>
          <label>
            显示名称
            <input
              value={display}
              onChange={(e) => setDisplay(e.target.value)}
              placeholder="选填，默认使用用户名"
            />
          </label>
        </div>
        <label>
          {user ? '重置密码（留空不修改）' : '初始密码'}
          <input
            type="password"
            autoComplete="new-password"
            minLength={8}
            required={!user}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="至少 8 个字符"
          />
          <small>
            {user
              ? '重置后，该用户的现有登录会话将失效。'
              : '通过你信任的方式把登录信息交给新用户。'}
          </small>
        </label>
        {owner && (
          <label>
            角色
            <select value={role} onChange={(e) => setRole(e.target.value)}>
              <option value="user">普通用户</option>
              <option value="admin">管理员</option>
            </select>
            <small>管理员可以创建和管理普通用户；各账号的数据仍相互独立。</small>
          </label>
        )}
        <ErrorNotice error={error} />
        <div className="modal-actions">
          <button type="button" className="secondary" onClick={onClose}>
            取消
          </button>
          <button className="primary" disabled={busy}>
            {busy ? '正在保存…' : user ? '保存用户' : '创建用户'}
          </button>
        </div>
      </form>
    </Modal>
  );
}
export function Users({ current, notify }: { current: Account; notify: (s: string) => void }) {
  const [items, setItems] = useState<User[]>([]),
    [total, setTotal] = useState(0),
    [page, setPage] = useState(0),
    [q, setQ] = useState(''),
    [query, setQuery] = useState('');
  const [editing, setEditing] = useState<User | null | undefined>(),
    [error, setError] = useState(''),
    [busy, setBusy] = useState('');
  const load = useCallback(async () => {
    try {
      const r = await api<User[]>(`/user?p=${page}&q=${encodeURIComponent(query)}`);
      setItems(r.data);
      setTotal(r.total || 0);
      setError('');
    } catch (e) {
      setError((e as Error).message);
    }
  }, [page, query]);
  useEffect(() => {
    void load();
  }, [load]);
  const canManage = (user: User) =>
    user.id !== current.id &&
    user.role !== 'owner' &&
    (current.role === 'owner' || user.role === 'user');
  async function action(user: User, remove = false) {
    if (
      !confirm(
        remove
          ? `永久删除用户 ${user.username} 及其渠道、消息和 Webhook？`
          : `${user.enabled ? '禁用' : '启用'}用户 ${user.username}？${user.enabled ? '该用户将退出登录，推送和 Webhook 也会停用。' : ''}`,
      )
    )
      return;
    setBusy(user.id);
    setError('');
    try {
      await api(
        `/user/${user.id}`,
        remove ? 'DELETE' : 'PATCH',
        remove ? undefined : { enabled: !user.enabled },
      );
      notify(remove ? '用户及其数据已删除' : '用户状态已更新');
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
          <div className="eyebrow">USER MANAGEMENT</div>
          <h1>
            用户管理<span className="title-dot">.</span>
          </h1>
          <p>为每个人创建独立的通知工作台。</p>
        </div>
        <button className="primary" onClick={() => setEditing(null)}>
          <Icon name="plus" />
          创建用户
        </button>
      </div>
      <ErrorNotice error={error} />
      <section className="panel">
        <div className="panel-heading">
          <div>
            <h2>
              用户列表 <span className="count">{total}</span>
            </h2>
            <p>管理账号与角色，渠道和消息按用户隔离。</p>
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
              aria-label="搜索用户"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="搜索用户名或显示名称…"
            />
            <button>搜索</button>
          </form>
        </div>
        {items.length ? (
          <div className="table-wrap">
            <table className="responsive-table users-table" role="table">
              <thead role="rowgroup">
                <tr role="row">
                  <th role="columnheader">用户</th>
                  <th role="columnheader">角色</th>
                  <th role="columnheader">状态</th>
                  <th role="columnheader">创建时间</th>
                  <th role="columnheader">操作</th>
                </tr>
              </thead>
              <tbody role="rowgroup">
                {items.map((user) => (
                  <tr role="row" key={user.id}>
                    <td role="cell" className="record-title">
                      <strong>{user.display_name}</strong>
                      <small className="id-preview">
                        {user.username}
                        {user.id === current.id ? ' · 当前账号' : ''}
                      </small>
                    </td>
                    <td role="cell" data-label="角色">
                      {roleLabel(user.role)}
                    </td>
                    <td role="cell" data-label="状态">
                      <span className={`badge ${user.enabled ? 'sent' : 'disabled'}`}>
                        <i />
                        {user.enabled ? '已启用' : '已禁用'}
                      </span>
                    </td>
                    <td role="cell" data-label="创建时间" className="date-cell">
                      {date(user.created_at)}
                    </td>
                    <td role="cell" className="row-actions">
                      {canManage(user) ? (
                        <>
                          <button
                            className="text-button"
                            disabled={busy === user.id}
                            onClick={() => setEditing(user)}
                          >
                            编辑 / 重置密码
                          </button>
                          <button
                            className="text-button"
                            disabled={busy === user.id}
                            onClick={() => action(user)}
                          >
                            {user.enabled ? '禁用' : '启用'}
                          </button>
                          <button
                            className="text-button danger"
                            disabled={busy === user.id || user.enabled}
                            title={user.enabled ? '先禁用后才能删除' : ''}
                            onClick={() => action(user, true)}
                          >
                            删除
                          </button>
                        </>
                      ) : (
                        <span className="muted">受保护账号</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <Empty title="没有匹配的用户">可以调整搜索词，或创建新用户。</Empty>
        )}
        <div className="pagination">
          <span>
            共 {total} 位用户 · 第 {page + 1} 页
          </span>
          <div>
            <button
              className="secondary small"
              disabled={!page}
              onClick={() => setPage((p) => p - 1)}
            >
              上一页
            </button>
            <button
              className="secondary small"
              disabled={(page + 1) * 20 >= total}
              onClick={() => setPage((p) => p + 1)}
            >
              下一页
            </button>
          </div>
        </div>
      </section>
      {editing !== undefined && (
        <Editor
          user={editing}
          owner={current.role === 'owner'}
          onClose={() => setEditing(undefined)}
          onSave={() => {
            setEditing(undefined);
            notify('用户已保存');
            void load();
          }}
        />
      )}
    </>
  );
}

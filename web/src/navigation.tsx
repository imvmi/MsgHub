import type { Account } from './api';
import { Icon, Logo } from './ui';

// Desktop shows a left sidebar; phones and tablets get a top bar plus a fixed bottom tab bar.
export function Navigation({
  user,
  view,
  items,
  onLogout,
}: {
  user: Account;
  view: string;
  items: string[][];
  onLogout: () => void;
}) {
  return (
    <aside className="sidebar">
      <div className="sidebar-header">
        <a className="brand" href="#messages">
          <span>
            <Logo />
          </span>
          星驿
        </a>
        <button
          type="button"
          className="icon-button header-logout"
          aria-label="退出登录"
          onClick={onLogout}
        >
          <Icon name="logout" />
        </button>
      </div>
      <nav aria-label="主导航">
        {items.map(([id, icon, label]) => (
          <a
            key={id}
            className={view === id ? 'active' : ''}
            aria-current={view === id ? 'page' : undefined}
            href={`#${id}`}
            onClick={() => window.scrollTo({ top: 0, behavior: 'instant' })}
          >
            <Icon name={icon} />
            <span>{label}</span>
          </a>
        ))}
      </nav>
      <div className="sidebar-bottom">
        <div className="user">
          <span>{user.username.slice(0, 1).toUpperCase()}</span>
          <div>
            <strong>{user.username}</strong>
            <small>
              {user.role === 'owner' ? '超级管理员' : user.role === 'admin' ? '管理员' : '普通用户'}
            </small>
          </div>
          <button className="icon-button" aria-label="退出登录" onClick={onLogout}>
            <Icon name="logout" />
          </button>
        </div>
      </div>
    </aside>
  );
}

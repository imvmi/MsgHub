import { useEffect, useState } from 'react';
import type { Account } from './api';
import { Icon, Logo } from './ui';

// On phones the bottom tab bar slides away while the page scrolls down and comes back when it
// scrolls up, nears the top or reaches the bottom. Desktop CSS ignores the flag.
function useHideOnScrollDown(view: string) {
  const [hidden, setHidden] = useState(false);
  useEffect(() => setHidden(false), [view]);
  useEffect(() => {
    let last = window.scrollY;
    let frame = 0;
    const update = () => {
      frame = 0;
      const y = window.scrollY;
      const bottom = document.documentElement.scrollHeight - window.innerHeight;
      if (y < 60 || y >= bottom - 4) setHidden(false);
      else if (y - last > 6) setHidden(true);
      else if (last - y > 6) setHidden(false);
      else return;
      last = y;
    };
    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(update);
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      window.removeEventListener('scroll', onScroll);
      cancelAnimationFrame(frame);
    };
  }, []);
  return [hidden, setHidden] as const;
}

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
  const [navHidden, setNavHidden] = useHideOnScrollDown(view);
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
      <nav
        aria-label="主导航"
        className={navHidden ? 'nav-hidden' : undefined}
        onFocus={() => setNavHidden(false)}
      >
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

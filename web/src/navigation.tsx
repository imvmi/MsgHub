import { useEffect, useId, useRef, useState } from 'react';
import type { Account } from './api';
import { Icon } from './ui';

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
  const [open, setOpen] = useState(false),
    menuId = useId();
  const toggle = useRef<HTMLButtonElement>(null),
    sidebar = useRef<HTMLElement>(null);
  function close() {
    // Return focus before hiding the currently focused navigation link.
    if (
      toggle.current?.getClientRects().length &&
      sidebar.current?.contains(document.activeElement)
    )
      toggle.current.focus({ preventScroll: true });
    setOpen(false);
  }
  useEffect(() => {
    close();
  }, [view]);
  useEffect(() => {
    const media = window.matchMedia('(max-width: 1024px)');
    const reset = () => setOpen(false);
    media.addEventListener('change', reset);
    return () => media.removeEventListener('change', reset);
  }, []);
  return (
    <aside
      ref={sidebar}
      className="sidebar"
      onKeyDown={(event) => {
        if (event.key === 'Escape' && open) {
          event.preventDefault();
          close();
        }
      }}
    >
      <div className="sidebar-header">
        <a className="brand" href="#messages" onClick={close}>
          <span>
            <Icon name="send" />
          </span>
          星驿
        </a>
        <button
          ref={toggle}
          type="button"
          className="secondary navigation-toggle"
          aria-label={open ? '收起导航' : '展开导航'}
          aria-expanded={open}
          aria-controls={menuId}
          onClick={() => setOpen((value) => !value)}
        >
          <Icon name={open ? 'close' : 'menu'} />
          <span>菜单</span>
        </button>
      </div>
      <div id={menuId} className={`sidebar-menu${open ? ' is-open' : ''}`}>
        <div className="workspace-label">
          个人工作台 <span>WORKERS</span>
        </div>
        <nav aria-label="主导航">
          {items.map(([id, icon, label]) => (
            <a
              key={id}
              className={view === id ? 'active' : ''}
              aria-current={view === id ? 'page' : undefined}
              href={`#${id}`}
              onClick={() => {
                close();
                window.scrollTo({ top: 0, behavior: 'instant' });
              }}
            >
              <Icon name={icon} />
              {label}
              {view === id && <i />}
            </a>
          ))}
        </nav>
        <div className="sidebar-bottom">
          <div className="user">
            <span>{user.username.slice(0, 1).toUpperCase()}</span>
            <div>
              <strong>{user.username}</strong>
              <small>
                {user.role === 'owner'
                  ? '超级管理员'
                  : user.role === 'admin'
                    ? '管理员'
                    : '普通用户'}
              </small>
            </div>
            <button className="icon-button" aria-label="退出登录" onClick={onLogout}>
              <Icon name="logout" />
            </button>
          </div>
        </div>
      </div>
    </aside>
  );
}

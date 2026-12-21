import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { marked } from 'marked';
import DOMPurify from 'dompurify';

/** The 星驿 mark: a large and a small four-point star. */
export function Logo() {
  return (
    <svg viewBox="0 0 64 64" aria-hidden="true" fill="currentColor">
      <path d="M29 13c1.6 9.4 5.6 13.4 15 15-9.4 1.6-13.4 5.6-15 15-1.6-9.4-5.6-13.4-15-15 9.4-1.6 13.4-5.6 15-15Z" />
      <path
        d="M46 37c.7 4 2.3 5.6 6.3 6.3-4 .7-5.6 2.3-6.3 6.3-.7-4-2.3-5.6-6.3-6.3 4-.7 5.6-2.3 6.3-6.3Z"
        opacity=".7"
      />
    </svg>
  );
}
export function Icon({ name }: { name: string }) {
  const paths: Record<string, string> = {
    menu: 'M4 6h16M4 12h16M4 18h16',
    users:
      'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M9 3a4 4 0 1 0 0 8 4 4 0 0 0 0-8M17 4a4 4 0 0 1 0 8M22 21v-2a4 4 0 0 0-3-4',
    send: 'm22 2-7 20-4-9-9-4 20-7Zm0 0L11 13',
    home: 'M3 10 12 3l9 7v10H3V10Zm6 10v-7h6v7',
    channel: 'M5 5h4v4H5zM15 15h4v4h-4zM7 9v8h8M9 7h8v8',
    hook: 'M7 12a4 4 0 1 1 4-4M7 12v5a3 3 0 0 0 3 3h4M14 20a4 4 0 1 0-4-4',
    book: 'M4 4h7a3 3 0 0 1 3 3v13a3 3 0 0 0-3-3H4V4Zm16 0h-3a3 3 0 0 0-3 3v13a3 3 0 0 1 3-3h3V4Z',
    settings:
      'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8ZM12 2v3m0 14v3M2 12h3m14 0h3M5 5l2 2m10 10 2 2M5 19l2-2M17 7l2-2',
    logout: 'M9 4H4v16h5m5-12 4 4-4 4m-5-4h12',
    plus: 'M12 5v14M5 12h14',
    search: 'M10 4a6 6 0 1 0 0 12 6 6 0 0 0 0-12Zm5 11 5 5',
    close: 'm6 6 12 12M6 18 18 6',
    check: 'm5 12 4 4 10-10',
    arrow: 'M5 12h14m-5-5 5 5-5 5',
    refresh: 'M20 7v5h-5M4 17v-5h5M5 8a8 8 0 0 1 13-3l2 2M4 17l2 2a8 8 0 0 0 13-3',
    lock: 'M6 10h12v11H6zM8 10V6a4 4 0 0 1 8 0v4',
    copy: 'M9 9h11v11H9zM5 15H4V4h11v1',
  };
  return (
    <svg
      width="20"
      height="20"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={paths[name] || paths.send} />
    </svg>
  );
}
export function Badge({ status }: { status: number | string }) {
  const map: Record<string, [string, string]> = {
    '1': ['等待发送', 'pending'],
    '2': ['发送成功', 'sent'],
    '3': ['发送失败', 'failed'],
    '4': ['队列处理中', 'pending'],
    sent: ['已送达', 'sent'],
    failed: ['失败', 'failed'],
    pending: ['等待发送', 'pending'],
    processing: ['发送中', 'pending'],
  };
  const [label, kind] = map[status] || [String(status), 'pending'];
  return (
    <span className={`badge ${kind}`}>
      <i />
      {label}
    </span>
  );
}
export function Modal({
  title,
  onClose,
  children,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null),
    titleId = useId();
  useEffect(() => {
    const dialog = ref.current,
      scrollY = window.scrollY;
    const { position, top, left, right } = document.body.style;
    document.body.style.position = 'fixed';
    document.body.style.top = `-${scrollY}px`;
    document.body.style.left = '0';
    document.body.style.right = '0';
    dialog?.showModal();
    return () => {
      dialog?.close();
      Object.assign(document.body.style, { position, top, left, right });
      window.scrollTo(0, scrollY);
    };
  }, []);
  return (
    <dialog ref={ref} onCancel={onClose} aria-labelledby={titleId} className="modal">
      <header>
        <h2 id={titleId} tabIndex={-1} autoFocus>
          {title}
        </h2>
        <button className="icon-button" aria-label="关闭" onClick={onClose}>
          <Icon name="close" />
        </button>
      </header>
      {children}
    </dialog>
  );
}
/** Read-only input with an inline copy button on its right edge. */
export function CopyField({ value }: { value: string }) {
  const [state, setState] = useState<'' | 'done' | 'error'>('');
  useEffect(() => {
    if (!state) return;
    const timer = setTimeout(() => setState(''), 1800);
    return () => clearTimeout(timer);
  }, [state]);
  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setState('done');
    } catch {
      setState('error');
    }
  }
  const label = state === 'done' ? '已复制' : state === 'error' ? '复制失败，请手动选择' : '复制';
  return (
    <span className="copy-field">
      <input readOnly value={value} onFocus={(e) => e.target.select()} />
      <button
        type="button"
        className={`icon-button copy-field-button${state === 'done' ? ' copied' : ''}`}
        aria-label={label}
        title={label}
        onClick={() => void copy()}
      >
        <Icon name={state === 'done' ? 'check' : 'copy'} />
      </button>
    </span>
  );
}
export function Markdown({ text, mode = 'markdown' }: { text: string; mode?: string }) {
  if (mode === 'raw' || mode === 'code') return <pre className="plain-content">{text}</pre>;
  const html = DOMPurify.sanitize(marked.parse(text, { async: false }), {
    USE_PROFILES: { html: true },
    FORBID_TAGS: ['img', 'style', 'iframe', 'form', 'input', 'button', 'video', 'audio'],
    FORBID_ATTR: ['style', 'id', 'name'],
  });
  return <div className="markdown" dangerouslySetInnerHTML={{ __html: html }} />;
}
export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="empty">
      <span className="empty-icon">
        <Icon name="send" />
      </span>
      <h3>{title}</h3>
      <p>{children}</p>
    </div>
  );
}
export function ErrorNotice({ error }: { error: string }) {
  return error ? (
    <div className="error" role="alert">
      {error}
    </div>
  ) : null;
}
/** Circled "?" button that toggles an inline help popover. */
export function HelpTip({
  label,
  above = false,
  closeLabel = '收起',
  children,
}: {
  label: string;
  above?: boolean;
  closeLabel?: string;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false),
    helpId = useId();
  return (
    <div className={`help-tip${above ? ' help-tip-above' : ''}`}>
      <button
        type="button"
        aria-label={label}
        aria-expanded={open}
        aria-controls={helpId}
        onClick={() => setOpen((value) => !value)}
      >
        ?
      </button>
      <div id={helpId} className="help-tip-popover" role="note" hidden={!open}>
        {children}
        <p>
          <button type="button" className="text-button" onClick={() => setOpen(false)}>
            {closeLabel}
          </button>
        </p>
      </div>
    </div>
  );
}

import { useRef, type ReactNode } from 'react';
import {
  customBodyTypes,
  customMethods,
  isSecretHeader,
  type CustomBodyType,
} from '../../shared/api';
import { Icon } from './ui';

export interface HeaderRow {
  id: string;
  name: string;
  value: string;
  /** The server holds a value it did not send back; leaving the field empty keeps it. */
  stored?: boolean;
}

const placeholders = ['title', 'description', 'content', 'url', 'to'];
const formatLabels: Record<CustomBodyType, string> = {
  json: 'JSON',
  form: '表单',
  text: '纯文本',
};
export const defaultTemplates: Record<CustomBodyType, string> = {
  json: '{\n  "text": "{{title}}\\n{{content}}"\n}',
  form: '{\n  "title": "{{title}}",\n  "content": "{{content}}"\n}',
  text: '{{title}}\n{{content}}',
};
const headerSuggestions = [
  'Authorization',
  'Content-Type',
  'Accept',
  'User-Agent',
  'X-Api-Key',
  'X-Request-Source',
];
const contentTypeSuggestions = [
  'application/json',
  'application/json; charset=utf-8',
  'application/x-www-form-urlencoded',
  'text/plain; charset=utf-8',
  'text/markdown',
];

export const newHeader = (name = '', value = ''): HeaderRow => ({
  id: crypto.randomUUID(),
  name,
  value,
});

const defaultFormRows = () => [
  newHeader('title', '{{title}}'),
  newHeader('content', '{{content}}'),
];

/** Form fields as editable rows; anything that is not a flat object gives no rows. */
export function formRows(template: unknown): HeaderRow[] {
  if (!template || typeof template !== 'object' || Array.isArray(template)) return [];
  return Object.entries(template)
    .filter(([, value]) => ['string', 'number', 'boolean'].includes(typeof value))
    .map(([name, value]) => newHeader(name, String(value)));
}

/** The stored form template. Throws an Error with a message for the user. */
export function formObject(rows: HeaderRow[]): Record<string, string> {
  const result: Record<string, string> = {};
  for (const row of rows) {
    const name = row.name.trim();
    if (!name && !row.value) continue;
    if (!name) throw new Error('表单字段名称不能为空');
    if (Object.hasOwn(result, name)) throw new Error(`表单字段 ${name} 重复`);
    result[name] = row.value;
  }
  if (!Object.keys(result).length) throw new Error('请至少填写一个表单字段');
  return result;
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function Segmented<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: readonly (readonly [T, string])[];
  onChange: (value: T) => void;
}) {
  return (
    <div className="segmented" role="radiogroup" aria-label={label}>
      {options.map(([key, text]) => (
        <button
          key={key}
          type="button"
          role="radio"
          aria-checked={value === key}
          className={value === key ? 'active' : ''}
          onClick={() => onChange(key)}
        >
          {text}
        </button>
      ))}
    </div>
  );
}

/** A field that `{{variable}}` chips insert into: the one that last had focus. */
interface Target {
  el: HTMLInputElement | HTMLTextAreaElement;
  set: (value: string) => void;
}

function KeyValueRows({
  rows,
  setRows,
  kind,
  max,
  onFocusValue,
  actions,
}: {
  rows: HeaderRow[];
  setRows: (rows: HeaderRow[]) => void;
  kind: 'header' | 'form';
  max: number;
  onFocusValue: (target: Target) => void;
  actions?: ReactNode;
}) {
  const header = kind === 'header';
  const update = (id: string, patch: Partial<HeaderRow>) =>
    setRows(rows.map((row) => (row.id === id ? { ...row, ...patch } : row)));
  return (
    <>
      {rows.length > 0 && (
        <div className="header-rows">
          {rows.map((row) => {
            const secret = header && isSecretHeader(row.name);
            const isContentType = header && row.name.trim().toLowerCase() === 'content-type';
            const label = header ? '请求头' : '字段';
            return (
              <div className="header-row" key={row.id}>
                <input
                  aria-label={`${label}名称`}
                  list={header ? 'custom-header-names' : undefined}
                  value={row.name}
                  onChange={(e) => update(row.id, { name: e.target.value })}
                  placeholder={header ? '名称' : '字段名，例如 title'}
                  spellCheck={false}
                  autoCapitalize="off"
                />
                <input
                  aria-label={`${row.name || label} 的值`}
                  list={isContentType ? 'custom-content-types' : undefined}
                  type={secret ? 'password' : 'text'}
                  autoComplete={secret ? 'new-password' : 'off'}
                  value={row.value}
                  onChange={(e) => update(row.id, { value: e.target.value })}
                  onFocus={(e) =>
                    onFocusValue({
                      el: e.currentTarget,
                      set: (value) => update(row.id, { value }),
                    })
                  }
                  placeholder={
                    row.stored
                      ? '已配置，留空保留'
                      : secret
                        ? '凭据，保存后不再显示'
                        : header
                          ? '值'
                          : '值，可用 {{content}} 等变量'
                  }
                  spellCheck={false}
                  autoCapitalize="off"
                />
                <button
                  type="button"
                  className="icon-button"
                  aria-label={`删除${label} ${row.name}`}
                  onClick={() => setRows(rows.filter((item) => item.id !== row.id))}
                >
                  <Icon name="close" />
                </button>
              </div>
            );
          })}
        </div>
      )}
      <div className="header-actions">
        <button
          type="button"
          className="text-button"
          disabled={rows.length >= max}
          onClick={() => setRows([...rows, newHeader()])}
        >
          <Icon name="plus" />
          {header ? '添加请求头' : '添加字段'}
        </button>
        {actions}
      </div>
    </>
  );
}

export function CustomHttpFields({
  method,
  setMethod,
  bodyType,
  setBodyType,
  template,
  setTemplate,
  headers,
  setHeaders,
  formFields,
  setFormFields,
}: {
  method: string;
  setMethod: (value: string) => void;
  bodyType: CustomBodyType;
  setBodyType: (value: CustomBodyType) => void;
  template: string;
  setTemplate: (value: string) => void;
  headers: HeaderRow[];
  setHeaders: (rows: HeaderRow[]) => void;
  formFields: HeaderRow[];
  setFormFields: (rows: HeaderRow[]) => void;
}) {
  const area = useRef<HTMLTextAreaElement>(null);
  const target = useRef<Target | null>(null);
  const hasBody = method !== 'GET';
  const contentTypeHeader = headers.find((h) => h.name.trim().toLowerCase() === 'content-type');
  const changeFormat = (format: CustomBodyType) => {
    if (format === bodyType) return;
    target.current = null;
    if (format === 'form') {
      // Keep fields the user wrote in JSON; the untouched JSON example becomes the form example.
      const edited = bodyType === 'json' && template !== defaultTemplates.json;
      const rows = edited ? formRows(parseJson(template)) : [];
      setFormFields(rows.length ? rows : defaultFormRows());
    } else if (format === 'json' && bodyType === 'form') {
      let fields: Record<string, string> | undefined;
      try {
        fields = formObject(formFields);
      } catch {
        fields = undefined;
      }
      setTemplate(fields ? JSON.stringify(fields, null, 2) : defaultTemplates.json);
    } else setTemplate(defaultTemplates[format]);
    setBodyType(format);
  };
  const insert = (name: string) => {
    const token = `{{${name}}}`;
    let current = target.current?.el.isConnected ? target.current : null;
    if (!current && bodyType !== 'form' && area.current)
      current = { el: area.current, set: setTemplate };
    if (!current) {
      // No field chosen yet in a form: fill the last empty value, or add a field.
      const empty = [...formFields].reverse().find((row) => !row.value);
      if (empty)
        setFormFields(
          formFields.map((row) => (row.id === empty.id ? { ...row, value: token } : row)),
        );
      else setFormFields([...formFields, newHeader(name, token)]);
      return;
    }
    const { el, set } = current;
    const start = el.selectionStart ?? el.value.length;
    const end = el.selectionEnd ?? start;
    set(el.value.slice(0, start) + token + el.value.slice(end));
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(start + token.length, start + token.length);
    });
  };
  const focusTemplate = () => {
    if (area.current) target.current = { el: area.current, set: setTemplate };
  };
  return (
    <div className="custom-http">
      <div className="field">
        <span>请求方法</span>
        <Segmented
          label="请求方法"
          value={method}
          options={customMethods.map((m) => [m, m] as const)}
          onChange={setMethod}
        />
        {!hasBody && <small>GET 请求不带请求体，消息内容可通过请求头传递。</small>}
      </div>
      {hasBody && (
        <>
          <div className="field">
            <span>请求体格式</span>
            <Segmented
              label="请求体格式"
              value={bodyType}
              options={Object.entries(formatLabels) as [CustomBodyType, string][]}
              onChange={changeFormat}
            />
            <small>
              Content-Type：
              <code>{contentTypeHeader?.value.trim() || customBodyTypes[bodyType]}</code>
              {contentTypeHeader ? '（由下方请求头指定）' : '（可在请求头中改写）'}
            </small>
          </div>
          {bodyType === 'form' ? (
            <div className="field">
              <span>表单字段</span>
              <KeyValueRows
                rows={formFields}
                setRows={setFormFields}
                kind="form"
                max={50}
                onFocusValue={(t) => (target.current = t)}
              />
            </div>
          ) : (
            <label>
              {bodyType === 'text' ? '请求体（纯文本）' : '请求模板（JSON 对象或数组）'}
              <textarea
                ref={area}
                className="code-input"
                rows={7}
                required
                spellCheck={false}
                value={template}
                onFocus={focusTemplate}
                onChange={(e) => setTemplate(e.target.value)}
              />
            </label>
          )}
        </>
      )}
      <div className="placeholder-chips">
        <small>插入变量（到光标处）：</small>
        {placeholders.map((name) => (
          <button
            key={name}
            type="button"
            className="chip"
            // Keep focus (and the caret) in the field being edited.
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => insert(name)}
          >
            {`{{${name}}}`}
          </button>
        ))}
      </div>
      <div className="field">
        <span>请求头</span>
        <KeyValueRows
          rows={headers}
          setRows={setHeaders}
          kind="header"
          max={20}
          onFocusValue={(t) => (target.current = t)}
          actions={
            <>
              {!headers.some((h) => h.name.trim().toLowerCase() === 'authorization') && (
                <button
                  type="button"
                  className="chip"
                  disabled={headers.length >= 20}
                  onClick={() => setHeaders([...headers, newHeader('Authorization', 'Bearer ')])}
                >
                  + Authorization
                </button>
              )}
              {hasBody && !contentTypeHeader && (
                <button
                  type="button"
                  className="chip"
                  disabled={headers.length >= 20}
                  onClick={() =>
                    setHeaders([...headers, newHeader('Content-Type', customBodyTypes[bodyType])])
                  }
                >
                  + Content-Type
                </button>
              )}
            </>
          }
        />
        <small>名称含 auth、token、key、secret 等的请求头按凭据保存，之后不再显示。</small>
      </div>
      <datalist id="custom-header-names">
        {headerSuggestions.map((name) => (
          <option key={name} value={name} />
        ))}
      </datalist>
      <datalist id="custom-content-types">
        {contentTypeSuggestions.map((name) => (
          <option key={name} value={name} />
        ))}
      </datalist>
    </div>
  );
}

import { useRef } from 'react';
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

/** Whether `text` already fits `format`, so switching formats need not replace it. */
function fits(text: string, format: CustomBodyType) {
  if (format === 'text') return false;
  try {
    const value: unknown = JSON.parse(text);
    if (!value || typeof value !== 'object') return false;
    if (format === 'json') return true;
    return (
      !Array.isArray(value) &&
      Object.values(value).every((item) => ['string', 'number', 'boolean'].includes(typeof item))
    );
  } catch {
    return false;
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

export function CustomHttpFields({
  method,
  setMethod,
  bodyType,
  setBodyType,
  template,
  setTemplate,
  headers,
  setHeaders,
}: {
  method: string;
  setMethod: (value: string) => void;
  bodyType: CustomBodyType;
  setBodyType: (value: CustomBodyType) => void;
  template: string;
  setTemplate: (value: string) => void;
  headers: HeaderRow[];
  setHeaders: (rows: HeaderRow[]) => void;
}) {
  const area = useRef<HTMLTextAreaElement>(null);
  const hasBody = method !== 'GET';
  const contentTypeHeader = headers.find((h) => h.name.trim().toLowerCase() === 'content-type');
  const changeFormat = (format: CustomBodyType) => {
    if (format === bodyType) return;
    if (!fits(template, format)) setTemplate(defaultTemplates[format]);
    setBodyType(format);
  };
  const insert = (name: string) => {
    const el = area.current;
    const token = `{{${name}}}`;
    if (!el) return setTemplate(template + token);
    const start = el.selectionStart ?? template.length;
    const end = el.selectionEnd ?? start;
    setTemplate(template.slice(0, start) + token + template.slice(end));
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(start + token.length, start + token.length);
    });
  };
  const update = (id: string, patch: Partial<HeaderRow>) =>
    setHeaders(headers.map((h) => (h.id === id ? { ...h, ...patch } : h)));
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
          <label>
            {bodyType === 'text'
              ? '请求体（纯文本）'
              : bodyType === 'form'
                ? '表单字段（JSON 对象，每个值为字符串或数字）'
                : '请求模板（JSON 对象或数组）'}
            <textarea
              ref={area}
              className="code-input"
              rows={7}
              required
              spellCheck={false}
              value={template}
              onChange={(e) => setTemplate(e.target.value)}
            />
          </label>
        </>
      )}
      {hasBody && (
        <div className="placeholder-chips">
          <small>点击插入变量：</small>
          {placeholders.map((name) => (
            <button key={name} type="button" className="chip" onClick={() => insert(name)}>
              {`{{${name}}}`}
            </button>
          ))}
        </div>
      )}
      <div className="field">
        <span>请求头</span>
        {headers.length > 0 && (
          <div className="header-rows">
            {headers.map((h) => {
              const secret = isSecretHeader(h.name);
              const isContentType = h.name.trim().toLowerCase() === 'content-type';
              return (
                <div className="header-row" key={h.id}>
                  <input
                    aria-label="请求头名称"
                    list="custom-header-names"
                    value={h.name}
                    onChange={(e) => update(h.id, { name: e.target.value })}
                    placeholder="名称"
                    spellCheck={false}
                    autoCapitalize="off"
                  />
                  <input
                    aria-label={`${h.name || '请求头'} 的值`}
                    list={isContentType ? 'custom-content-types' : undefined}
                    type={secret ? 'password' : 'text'}
                    autoComplete={secret ? 'new-password' : 'off'}
                    value={h.value}
                    onChange={(e) => update(h.id, { value: e.target.value })}
                    placeholder={
                      h.stored ? '已配置，留空保留' : secret ? '凭据，保存后不再显示' : '值'
                    }
                    spellCheck={false}
                    autoCapitalize="off"
                  />
                  <button
                    type="button"
                    className="icon-button"
                    aria-label={`删除请求头 ${h.name}`}
                    onClick={() => setHeaders(headers.filter((row) => row.id !== h.id))}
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
            disabled={headers.length >= 20}
            onClick={() => setHeaders([...headers, newHeader()])}
          >
            <Icon name="plus" />
            添加请求头
          </button>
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
        </div>
        <small>
          值里也可以用 {'{{title}}'} 等变量。名称含 auth、token、key、secret
          等的请求头按凭据保存，之后不再显示。
        </small>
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

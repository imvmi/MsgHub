import { useEffect, useRef, useState } from 'react';
import { api } from './api';
import { ErrorNotice, Markdown } from './ui';

interface Preview {
  title: string;
  description: string;
  content: string;
  url: string;
  render_mode: string;
}
export function WebhookPreview({
  extract,
  construct,
  condition,
}: {
  extract: string;
  construct: string;
  condition: string;
}) {
  const [input, setInput] = useState(''),
    [result, setResult] = useState<Preview>(),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false);
  const sequence = useRef(0);
  useEffect(() => {
    sequence.current++;
    setResult(undefined);
    setError('');
    setBusy(false);
    return () => {
      // A plain counter, not a DOM node: bumping it on cleanup drops stale responses.
      // eslint-disable-next-line react-hooks/exhaustive-deps
      sequence.current++;
    };
  }, [extract, construct, condition]);
  function changeInput(value: string) {
    sequence.current++;
    setInput(value);
    setResult(undefined);
    setError('');
    setBusy(false);
  }
  async function preview() {
    const seq = ++sequence.current;
    setBusy(true);
    setError('');
    setResult(undefined);
    try {
      const parse = (value: string, label: string) => {
        try {
          return JSON.parse(value);
        } catch {
          throw new Error(`${label}必须为有效 JSON。`);
        }
      };
      const response = await api<Preview>('/webhook-preview', 'POST', {
        extract_rule: parse(extract, '提取规则'),
        construct_rule: parse(construct, '消息构造规则'),
        condition_rule: JSON.parse(condition),
        input: parse(input, '示例请求'),
      });
      if (sequence.current === seq) setResult(response.data);
    } catch (e) {
      if (sequence.current === seq) setError((e as Error).message);
    } finally {
      if (sequence.current === seq) setBusy(false);
    }
  }
  return (
    <details className="webhook-preview">
      <summary>预览消息</summary>
      <p className="webhook-rule-hint">
        粘贴一份实际请求 JSON，检查提取、条件处理和最终内容。预览不会保存配置或发送消息。
      </p>
      <label>
        示例请求 JSON
        <textarea
          className="code-input"
          rows={7}
          value={input}
          onChange={(event) => changeInput(event.target.value)}
          placeholder={'{\n  "items": [{"name": "服务 A", "status": "正常"}]\n}'}
        />
      </label>
      <button
        type="button"
        className="secondary"
        disabled={busy || !input.trim()}
        onClick={preview}
      >
        {busy ? '正在预览…' : '生成预览'}
      </button>
      <ErrorNotice error={error} />
      {result && (
        <section className="webhook-preview-result" aria-label="消息预览" aria-live="polite">
          <h3>{result.title}</h3>
          {result.description && <Markdown text={result.description} mode={result.render_mode} />}
          {result.content && <Markdown text={result.content} mode={result.render_mode} />}
          {result.url && <p className="mono">{result.url}</p>}
          <p className="webhook-rule-hint">预览已完成；渠道凭据与平台投递结果需在发送后查看。</p>
        </section>
      )}
    </details>
  );
}

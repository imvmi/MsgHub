import { ApiError } from './errors';

type Leaf =
  | { kind: 'text'; value: string }
  | { kind: 'variable'; name: string }
  | { kind: 'item'; path: string[] }
  | { kind: 'index'; oneBased: boolean };
export type TemplateNode = Leaf | { kind: 'each'; name: string; body: Leaf[]; empty: Leaf[] };
export interface TemplateBudget {
  iterations: number;
}
const identifier = /^[a-zA-Z][a-zA-Z0-9_]*$/;
const pathPattern = /^[a-zA-Z0-9_-]+(?:\.[a-zA-Z0-9_-]+)*$/;
const forbidden = new Set(['__proto__', 'constructor', 'prototype']);

export function textValue(value: unknown): string {
  return value === null || value === undefined
    ? ''
    : typeof value === 'object'
      ? JSON.stringify(value)
      : String(value);
}

// Parse control flow once. Inserted data is never parsed as another template.
export function compileTemplate(
  template: string,
  variables: Record<string, string>,
  label: string,
): TemplateNode[] {
  const nodes: TemplateNode[] = [];
  let loop: Extract<TemplateNode, { kind: 'each' }> | undefined,
    empty = false,
    count = 0,
    cursor = 0;
  const fail = (message: string, offset: number): never => {
    const before = template.slice(0, offset),
      line = before.split('\n').length,
      column = offset - before.lastIndexOf('\n');
    throw new ApiError(`${label} 第 ${line} 行第 ${column} 列：${message}`);
  };
  const add = (node: Leaf, offset: number) => {
    if (++count > 1000) fail('模板节点超过 1000 个', offset);
    if (loop) (empty ? loop.empty : loop.body).push(node);
    else nodes.push(node);
  };
  const variable = (name: string, offset: number) => {
    if (!Object.hasOwn(variables, name)) fail(`引用了未定义的变量：${name}`, offset);
    add({ kind: 'variable', name }, offset);
  };
  const tokens = /\\\{\{|\{\{|\$([a-zA-Z][a-zA-Z0-9_]*)/g;
  for (let match = tokens.exec(template); match; match = tokens.exec(template)) {
    const offset = match.index;
    if (offset > cursor) add({ kind: 'text', value: template.slice(cursor, offset) }, cursor);
    cursor = tokens.lastIndex;
    if (match[0] === '\\{{') {
      add({ kind: 'text', value: '{{' }, offset);
      continue;
    }
    if (match[1]) {
      variable(match[1], offset);
      continue;
    }
    const end = template.indexOf('}}', cursor);
    if (end === -1) fail('模板标签未闭合', offset);
    const tag = template.slice(cursor, end).trim();
    cursor = end + 2;
    tokens.lastIndex = cursor;
    const start = /^#each\s+([a-zA-Z][a-zA-Z0-9_]*)$/.exec(tag);
    if (start) {
      if (loop) fail('暂不支持嵌套循环', offset);
      const name = start[1]!;
      if (!Object.hasOwn(variables, name)) fail(`循环引用了未定义的变量：${name}`, offset);
      if (++count > 1000) fail('模板节点超过 1000 个', offset);
      loop = { kind: 'each', name, body: [], empty: [] };
      nodes.push(loop);
      empty = false;
    } else if (tag === 'else') {
      if (!loop || empty) fail('else 必须在循环中且只能出现一次', offset);
      empty = true;
    } else if (tag === '/each') {
      if (!loop) fail('缺少对应的 #each', offset);
      loop = undefined;
      empty = false;
    } else if (tag === '@index' || tag === '@number') {
      if (!loop || empty) fail('序号只能在循环体内使用', offset);
      add({ kind: 'index', oneBased: tag === '@number' }, offset);
    } else if (tag === 'item' && loop && !empty) {
      add({ kind: 'item', path: [] }, offset);
    } else if (tag.startsWith('item.')) {
      if (!loop || empty) fail('当前项字段只能在循环体内使用', offset);
      const path = tag.slice(5);
      if (
        path.length > 256 ||
        !pathPattern.test(path) ||
        path.split('.').some((segment) => forbidden.has(segment))
      )
        fail('当前项路径无效或包含禁止访问的属性', offset);
      add({ kind: 'item', path: path.split('.') }, offset);
    } else if (identifier.test(tag)) variable(tag, offset);
    else fail(`不支持的模板标签：${tag.slice(0, 80)}`, offset);
  }
  if (cursor < template.length) add({ kind: 'text', value: template.slice(cursor) }, cursor);
  if (loop) fail(`循环 ${loop.name} 缺少 {{/each}}`, template.length);
  return nodes;
}

export function renderListTemplate(
  nodes: TemplateNode[],
  values: Record<string, string>,
  lists: Record<string, unknown>,
  limit: number,
  label: string,
  budget: TemplateBudget,
): string {
  const parts: string[] = [];
  let bytes = 0;
  const encoder = new TextEncoder();
  const append = (value: string) => {
    bytes += encoder.encode(value).byteLength;
    if (bytes > limit) throw new ApiError(`${label} 渲染结果超过 ${limit} 字节限制`, 413);
    parts.push(value);
  };
  const render = (leaves: Leaf[], context?: { item: unknown; index: number; name: string }) => {
    for (const node of leaves) {
      if (node.kind === 'text') append(node.value);
      else if (node.kind === 'variable') append(values[node.name] ?? '');
      else if (node.kind === 'index') append(String(context!.index + (node.oneBased ? 1 : 0)));
      else {
        let value = context!.item;
        for (const segment of node.path) {
          if (value === null || typeof value !== 'object' || !Object.hasOwn(value, segment))
            throw new ApiError(
              `${label}：循环 ${context!.name} 第 ${context!.index + 1} 项缺少字段 item.${node.path.join('.')}`,
            );
          value = (value as Record<string, unknown>)[segment];
        }
        append(textValue(value));
      }
    }
  };
  for (const node of nodes) {
    if (node.kind !== 'each') {
      render([node]);
      continue;
    }
    const items = lists[node.name];
    if (!Array.isArray(items)) throw new ApiError(`${label}：循环变量 ${node.name} 必须为数组`);
    if (items.length > 100) throw new ApiError(`${label}：循环 ${node.name} 超过 100 项限制`, 413);
    budget.iterations += items.length;
    if (budget.iterations > 200) throw new ApiError('一条消息的循环累计超过 200 次限制', 413);
    if (!items.length) render(node.empty);
    else
      for (const [index, item] of items.entries())
        render(node.body, { item, index, name: node.name });
  }
  return parts.join('');
}

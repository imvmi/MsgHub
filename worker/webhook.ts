import { ApiError } from './errors';
import { field, record } from './input';
import {
  compileTemplate,
  renderListTemplate,
  textValue,
  type TemplateNode,
} from './webhook-template';

export interface WebhookRow {
  owner_id: string;
  id: string;
  name: string;
  channel: string;
  enabled: number;
  token_hash: string;
  auth_required: number;
  extract_rule: string;
  condition_rule: string;
  construct_rule: string;
  created_at: number;
  updated_at: number;
}
type ConditionOperator =
  | 'eq'
  | 'ne'
  | 'in'
  | 'not_in'
  | 'contains'
  | 'not_contains'
  | 'starts_with'
  | 'ends_with'
  | 'is_empty'
  | 'not_empty'
  | 'gt'
  | 'gte'
  | 'lt'
  | 'lte';
interface WebhookCondition {
  field: string;
  op: ConditionOperator;
  value?: string | string[];
  value_from?: string;
  case_sensitive?: boolean;
}
interface WebhookConditionRule {
  match: 'all' | 'any';
  when: WebhookCondition[];
  set: Record<string, string>;
}
const constructFields = ['title', 'description', 'content', 'url'] as const;
type ConstructField = (typeof constructFields)[number];
type ConstructRule = Partial<Record<ConstructField, string>> & { $version?: 2 };
export interface WebhookRules {
  extract: Record<string, string>;
  condition: WebhookConditionRule[];
  construct: ConstructRule;
  templates?: Partial<Record<ConstructField, TemplateNode[]>>;
}
const outputLimits: Record<ConstructField, number> = {
  title: 256,
  description: 8192,
  content: 16384,
  url: 2048,
};

const variablePattern = /\$([a-zA-Z][a-zA-Z0-9_]*)|\{\{([a-zA-Z][a-zA-Z0-9_]*)\}\}/g;
const operators = new Set<ConditionOperator>([
  'eq',
  'ne',
  'in',
  'not_in',
  'contains',
  'not_contains',
  'starts_with',
  'ends_with',
  'is_empty',
  'not_empty',
  'gt',
  'gte',
  'lt',
  'lte',
]);
const valueOperators = new Set<ConditionOperator>([
  'eq',
  'ne',
  'contains',
  'not_contains',
  'starts_with',
  'ends_with',
  'gt',
  'gte',
  'lt',
  'lte',
]);
const numericOperators = new Set<ConditionOperator>(['gt', 'gte', 'lt', 'lte']);
const caseOperators = new Set<ConditionOperator>([
  'eq',
  'ne',
  'in',
  'not_in',
  'contains',
  'not_contains',
  'starts_with',
  'ends_with',
]);

function variableName(value: unknown, label: string): string {
  if (typeof value !== 'string' || !/^[a-zA-Z][a-zA-Z0-9_]{0,31}$/.test(value))
    throw new ApiError(`${label}需为已定义的提取变量名`);
  return value;
}

function scalar(value: unknown, label: string): string {
  if (value === null) return '';
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new ApiError(`${label}必须为有限数值`);
    return String(value);
  }
  if (typeof value === 'string' || typeof value === 'boolean') return String(value);
  throw new ApiError(`${label}必须为字符串、数字、布尔值或 null`);
}

function assertTemplateVariables(
  template: string,
  extract: Record<string, string>,
  label: string,
): void {
  for (const match of template.matchAll(variablePattern)) {
    if (!Object.hasOwn(extract, match[1] ?? match[2]!))
      throw new ApiError(`${label}引用了未定义的变量`);
  }
}

function validateConditions(
  input: unknown,
  extract: Record<string, string>,
): WebhookConditionRule[] {
  if (!Array.isArray(input)) throw new ApiError('条件处理规则必须为 JSON 数组');
  if (input.length > 20) throw new ApiError('最多支持 20 条条件处理规则');
  return input.map((item, ruleIndex) => {
    const label = `条件规则第 ${ruleIndex + 1} 条`;
    const raw = record(item);
    for (const key of Object.keys(raw))
      if (!['match', 'when', 'set'].includes(key))
        throw new ApiError(`${label}包含不支持的字段：${key}`);
    const match = raw.match ?? 'all';
    if (match !== 'all' && match !== 'any')
      throw new ApiError(`${label}的 match 只能为 all 或 any`);
    if (!Array.isArray(raw.when) || !raw.when.length || raw.when.length > 10)
      throw new ApiError(`${label}需要 1–10 个 when 条件`);
    const when = raw.when.map((item, conditionIndex) => {
      const conditionLabel = `${label}的第 ${conditionIndex + 1} 个条件`;
      const condition = record(item),
        fieldName = variableName(condition.field, conditionLabel + ' field ');
      if (!Object.hasOwn(extract, fieldName))
        throw new ApiError(`${conditionLabel}引用了未定义的变量：${fieldName}`);
      if (typeof condition.op !== 'string' || !operators.has(condition.op as ConditionOperator))
        throw new ApiError(`${conditionLabel}使用了不支持的操作符`);
      const op = condition.op as ConditionOperator;
      for (const key of Object.keys(condition))
        if (!['field', 'op', 'value', 'value_from', 'case_sensitive'].includes(key))
          throw new ApiError(`${conditionLabel}包含不支持的字段：${key}`);
      if (condition.case_sensitive !== undefined && typeof condition.case_sensitive !== 'boolean')
        throw new ApiError(`${conditionLabel}的 case_sensitive 必须为布尔值`);
      if (condition.case_sensitive !== undefined && !caseOperators.has(op))
        throw new ApiError(`${conditionLabel}的 ${op} 操作不支持 case_sensitive`);
      const hasValue = Object.hasOwn(condition, 'value'),
        hasValueFrom = Object.hasOwn(condition, 'value_from');
      if (op === 'is_empty' || op === 'not_empty') {
        if (hasValue || hasValueFrom)
          throw new ApiError(`${conditionLabel}的 ${op} 操作不需要 value 或 value_from`);
        return {
          field: fieldName,
          op,
          case_sensitive: condition.case_sensitive,
        } satisfies WebhookCondition;
      }
      if (hasValue === hasValueFrom)
        throw new ApiError(`${conditionLabel}必须且只能提供 value 或 value_from`);
      if (hasValueFrom) {
        if (!valueOperators.has(op))
          throw new ApiError(`${conditionLabel}的 ${op} 操作不支持 value_from`);
        const valueFrom = variableName(condition.value_from, conditionLabel + ' value_from ');
        if (!Object.hasOwn(extract, valueFrom))
          throw new ApiError(`${conditionLabel}引用了未定义的变量：${valueFrom}`);
        return {
          field: fieldName,
          op,
          value_from: valueFrom,
          case_sensitive: condition.case_sensitive,
        } satisfies WebhookCondition;
      }
      if (op === 'in' || op === 'not_in') {
        if (
          !Array.isArray(condition.value) ||
          !condition.value.length ||
          condition.value.length > 50
        )
          throw new ApiError(`${conditionLabel}的 value 必须为包含 1–50 项的数组`);
        return {
          field: fieldName,
          op,
          value: condition.value.map((value, index) =>
            scalar(value, `${conditionLabel}的 value[${index}]`),
          ),
          case_sensitive: condition.case_sensitive,
        } satisfies WebhookCondition;
      }
      const value = scalar(condition.value, conditionLabel + '的 value');
      if (numericOperators.has(op) && (value.trim() === '' || !Number.isFinite(Number(value))))
        throw new ApiError(`${conditionLabel}的 ${op} 比较值必须为有效数值`);
      return {
        field: fieldName,
        op,
        value,
        case_sensitive: condition.case_sensitive,
      } satisfies WebhookCondition;
    });
    const changes = record(raw.set);
    if (!Object.keys(changes).length || Object.keys(changes).length > 10)
      throw new ApiError(`${label}需要设置 1–10 个变量`);
    const set: Record<string, string> = {};
    for (const [key, value] of Object.entries(changes)) {
      variableName(key, label + '的 set 字段 ');
      if (!Object.hasOwn(extract, key)) throw new ApiError(`${label}尝试设置未定义的变量：${key}`);
      const normalized = scalar(value, `${label}设置的 ${key}`);
      if (new TextEncoder().encode(normalized).byteLength > 16384)
        throw new ApiError(`${label}设置的 ${key} 太长`);
      assertTemplateVariables(normalized, extract, label + '的 set');
      set[key] = normalized;
    }
    return { match, when, set };
  });
}

export function validateRules(
  extract: unknown,
  construct: unknown,
  condition: unknown = [],
): WebhookRules {
  const rules = record(extract),
    template = record(construct);
  if (Object.keys(rules).length > 20) throw new ApiError('最多支持 20 个提取字段');
  const validated: Record<string, string> = {};
  for (const [key, value] of Object.entries(rules)) {
    if (!/^[a-zA-Z][a-zA-Z0-9_]{0,31}$/.test(key))
      throw new ApiError('提取变量名需为字母开头的字母、数字或下划线');
    if (
      typeof value !== 'string' ||
      value.length > 256 ||
      !/^[a-zA-Z0-9_-]+(?:\.[a-zA-Z0-9_-]+)*$/.test(value) ||
      value.split('.').some((x) => ['__proto__', 'constructor', 'prototype'].includes(x))
    ) {
      throw new ApiError(
        '提取路径仅支持点分属性和数组下标，例如 repository.name、commits.0.message；暂不支持 GJSON 查询表达式',
      );
    }
    validated[key] = value;
  }
  const result: ConstructRule = {};
  const templates: Partial<Record<ConstructField, TemplateNode[]>> = {};
  if (Object.hasOwn(template, '$version')) {
    if (template.$version !== 2) throw new ApiError('构造规则 $version 仅支持 2；旧版请省略此字段');
    result.$version = 2;
  }
  for (const key of Object.keys(template)) {
    if (!['title', 'description', 'content', 'url', '$version'].includes(key))
      throw new ApiError('构造规则仅支持 title、description、content、url 和 $version');
  }
  for (const key of constructFields) {
    if (!Object.hasOwn(template, key)) continue;
    result[key] = field(template, key, 16384);
    if (result.$version === 2)
      templates[key] = compileTemplate(result[key]!, validated, `构造规则 ${key}`);
    else assertTemplateVariables(result[key]!, validated, '构造规则');
  }
  if (!result.description && !result.content)
    throw new ApiError('构造规则需要 description 或 content');
  const conditions = validateConditions(condition === undefined ? [] : condition, validated);
  const lists = new Set(
    Object.values(templates).flatMap((nodes) =>
      nodes.filter((node) => node.kind === 'each').map((node) => node.name),
    ),
  );
  for (const rule of conditions)
    for (const name of Object.keys(rule.set))
      if (lists.has(name))
        throw new ApiError(`条件规则不能修改循环来源变量：${name}；请使用另一个提取变量`);
  return {
    extract: validated,
    condition: conditions,
    construct: result,
    ...(result.$version === 2 ? { templates } : {}),
  };
}

function renderTemplate(template: string, values: Record<string, string>, bounded = false): string {
  if (!bounded)
    return template.replace(
      variablePattern,
      (_all, a: string | undefined, b: string | undefined) => values[a ?? b ?? ''] ?? '',
    );
  const parts: string[] = [],
    encoder = new TextEncoder();
  let cursor = 0,
    bytes = 0;
  const append = (value: string) => {
    bytes += encoder.encode(value).byteLength;
    if (bytes > 16384) throw new ApiError('条件赋值的展开结果超过 16384 字节限制', 413);
    parts.push(value);
  };
  for (const match of template.matchAll(variablePattern)) {
    append(template.slice(cursor, match.index));
    append(values[match[1] ?? match[2]!] ?? '');
    cursor = match.index! + match[0].length;
  }
  append(template.slice(cursor));
  return parts.join('');
}

function numberValue(value: string, label: string): number {
  if (value.trim() === '' || !Number.isFinite(Number(value)))
    throw new ApiError(`${label}不是有效数值`);
  return Number(value);
}

function conditionMatches(
  condition: WebhookCondition,
  values: Record<string, string>,
  ruleIndex: number,
): boolean {
  const left = values[condition.field] ?? '',
    caseSensitive = condition.case_sensitive !== false;
  if (condition.op === 'is_empty') return left === '';
  if (condition.op === 'not_empty') return left !== '';
  const right = condition.value_from ? (values[condition.value_from] ?? '') : condition.value!;
  if (numericOperators.has(condition.op)) {
    const a = numberValue(left, `条件规则第 ${ruleIndex + 1} 条的 ${condition.field}`),
      b = numberValue(right as string, `条件规则第 ${ruleIndex + 1} 条的比较值`);
    if (condition.op === 'gt') return a > b;
    if (condition.op === 'gte') return a >= b;
    if (condition.op === 'lt') return a < b;
    return a <= b;
  }
  const normalize = (value: string) => (caseSensitive ? value : value.toLowerCase());
  const a = normalize(left);
  if (condition.op === 'in' || condition.op === 'not_in') {
    const included = (right as string[]).some((value) => normalize(value) === a);
    return condition.op === 'in' ? included : !included;
  }
  const b = normalize(right as string);
  if (condition.op === 'eq') return a === b;
  if (condition.op === 'ne') return a !== b;
  if (condition.op === 'contains') return a.includes(b);
  if (condition.op === 'not_contains') return !a.includes(b);
  if (condition.op === 'starts_with') return a.startsWith(b);
  return a.endsWith(b);
}

function extractValues(
  extract: Record<string, string>,
  input: Record<string, unknown>,
): Record<string, unknown> {
  const values: Record<string, unknown> = {};
  for (const [key, path] of Object.entries(extract)) {
    let value: unknown = input;
    for (const segment of path.split('.')) {
      if (!value || typeof value !== 'object' || !Object.hasOwn(value, segment))
        throw new ApiError(`缺少提取字段：${key}`);
      value = (value as Record<string, unknown>)[segment];
    }
    values[key] = value;
  }
  return values;
}

export function constructMessage(
  rules: WebhookRules,
  input: Record<string, unknown>,
): Record<string, string> {
  const extracted = extractValues(rules.extract, input);
  const original = Object.fromEntries(
      Object.entries(extracted).map(([key, value]) => [key, textValue(value)]),
    ),
    values = { ...original };
  for (const [index, rule] of rules.condition.entries()) {
    const matched =
      rule.match === 'all'
        ? rule.when.every((condition) => conditionMatches(condition, original, index))
        : rule.when.some((condition) => conditionMatches(condition, original, index));
    if (matched)
      for (const [key, value] of Object.entries(rule.set))
        values[key] = renderTemplate(value, original, rules.construct.$version === 2);
  }
  const output: Record<string, string> = {},
    budget = { iterations: 0 };
  for (const key of constructFields) {
    const template = rules.construct[key];
    if (template === undefined) continue;
    output[key] =
      rules.construct.$version === 2
        ? renderListTemplate(
            rules.templates?.[key] ?? compileTemplate(template, rules.extract, `构造规则 ${key}`),
            values,
            extracted,
            outputLimits[key],
            key,
            budget,
          )
        : renderTemplate(template, values);
  }
  return output;
}

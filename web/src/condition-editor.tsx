import { Icon } from './ui';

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
type ValueMode = 'literal' | 'variable';

interface ConditionDraft {
  id: string;
  field: string;
  op: ConditionOperator;
  valueMode: ValueMode;
  value: string;
  valueFrom: string;
  caseSensitive: boolean;
}
interface AssignmentDraft {
  id: string;
  field: string;
  value: string;
}
export interface ConditionRuleDraft {
  id: string;
  match: 'all' | 'any';
  when: ConditionDraft[];
  sets: AssignmentDraft[];
}

const operatorLabels: Record<ConditionOperator, string> = {
  eq: '等于',
  ne: '不等于',
  in: '属于列表',
  not_in: '不属于列表',
  contains: '包含',
  not_contains: '不包含',
  starts_with: '开头是',
  ends_with: '结尾是',
  is_empty: '为空',
  not_empty: '不为空',
  gt: '大于',
  gte: '大于等于',
  lt: '小于',
  lte: '小于等于',
};
const operators = Object.keys(operatorLabels) as ConditionOperator[];
const noValueOperators = new Set<ConditionOperator>(['is_empty', 'not_empty']);
const listOperators = new Set<ConditionOperator>(['in', 'not_in']);
const numericOperators = new Set<ConditionOperator>(['gt', 'gte', 'lt', 'lte']);
const variableValueOperators = new Set<ConditionOperator>([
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
let nextId = 0;
const id = (prefix: string) => `${prefix}-${++nextId}`;

function newCondition(variables: string[]): ConditionDraft {
  return {
    id: id('condition'),
    field: variables[0] || '',
    op: 'eq',
    valueMode: 'literal',
    value: '',
    valueFrom: variables[0] || '',
    caseSensitive: false,
  };
}
function newAssignment(variables: string[]): AssignmentDraft {
  return { id: id('assignment'), field: variables[0] || '', value: '' };
}
function newRule(variables: string[]): ConditionRuleDraft {
  return {
    id: id('rule'),
    match: 'all',
    when: [newCondition(variables)],
    sets: [newAssignment(variables)],
  };
}

export function extractVariableNames(raw: string): string[] {
  try {
    const value = JSON.parse(raw);
    return value && typeof value === 'object' && !Array.isArray(value)
      ? Object.keys(value).filter((key) => /^[a-zA-Z][a-zA-Z0-9_]{0,31}$/.test(key))
      : [];
  } catch {
    return [];
  }
}

export function parseConditionRules(raw: string): ConditionRuleDraft[] {
  try {
    const value = JSON.parse(raw);
    if (!Array.isArray(value)) return [];
    return value.map((item) => {
      const rule = item && typeof item === 'object' ? (item as Record<string, unknown>) : {};
      const when = Array.isArray(rule.when)
        ? rule.when.map((item) => {
            const condition =
              item && typeof item === 'object' ? (item as Record<string, unknown>) : {};
            return {
              id: id('condition'),
              field: typeof condition.field === 'string' ? condition.field : '',
              op: operators.includes(condition.op as ConditionOperator)
                ? (condition.op as ConditionOperator)
                : 'eq',
              valueMode: typeof condition.value_from === 'string' ? 'variable' : 'literal',
              value: Array.isArray(condition.value)
                ? condition.value.map(String).join(', ')
                : condition.value === undefined
                  ? ''
                  : String(condition.value),
              valueFrom: typeof condition.value_from === 'string' ? condition.value_from : '',
              caseSensitive: condition.case_sensitive === true,
            } satisfies ConditionDraft;
          })
        : [];
      const entries =
        rule.set && typeof rule.set === 'object' && !Array.isArray(rule.set)
          ? Object.entries(rule.set as Record<string, unknown>)
          : [];
      return {
        id: id('rule'),
        match: rule.match === 'any' ? 'any' : 'all',
        when: when.length ? when : [newCondition([])],
        sets: entries.length
          ? entries.map(([field, value]) => ({
              id: id('assignment'),
              field,
              value: value === undefined ? '' : String(value),
            }))
          : [newAssignment([])],
      };
    });
  } catch {
    return [];
  }
}

export function serializeConditionRules(rules: ConditionRuleDraft[]): unknown[] {
  return rules.map((rule) => ({
    match: rule.match,
    when: rule.when.map((condition) => {
      const result: Record<string, unknown> = { field: condition.field, op: condition.op };
      if (caseOperators.has(condition.op) && condition.caseSensitive) result.case_sensitive = true;
      if (noValueOperators.has(condition.op)) return result;
      if (condition.valueMode === 'variable' && variableValueOperators.has(condition.op))
        result.value_from = condition.valueFrom;
      else if (listOperators.has(condition.op))
        result.value = condition.value
          .split(/[\n,]/)
          .map((value) => value.trim())
          .filter(Boolean);
      else result.value = condition.value;
      return result;
    }),
    set: Object.fromEntries(rule.sets.map((change) => [change.field, change.value])),
  }));
}

function VariableOptions({
  variables,
  current,
  unavailable = '尚无可用变量',
}: {
  variables: string[];
  current: string;
  unavailable?: string;
}) {
  return (
    <>
      {!variables.length && <option value="">{unavailable}</option>}
      {current && !variables.includes(current) && (
        <option value={current}>{current}（未定义）</option>
      )}
      {variables.map((variable) => (
        <option key={variable} value={variable}>
          {variable}
        </option>
      ))}
    </>
  );
}

export function ConditionEditor({
  variables,
  rules,
  onChange,
}: {
  variables: string[];
  rules: ConditionRuleDraft[];
  onChange: (rules: ConditionRuleDraft[]) => void;
}) {
  const replaceRule = (index: number, rule: ConditionRuleDraft) =>
    onChange(rules.map((item, itemIndex) => (itemIndex === index ? rule : item)));
  const addRule = () => onChange([...rules, newRule(variables)]);
  return (
    <div className="condition-rule-builder">
      {!rules.length ? (
        <div className="condition-empty">
          <strong>尚未添加条件处理规则</strong>
          <p>Webhook 将直接使用提取结果构造消息。</p>
        </div>
      ) : (
        rules.map((rule, ruleIndex) => (
          <section className="condition-rule-card" key={rule.id}>
            <header>
              <strong>处理规则 {ruleIndex + 1}</strong>
              <div className="condition-rule-header-actions">
                <label>
                  匹配方式
                  <select
                    aria-label={`规则 ${ruleIndex + 1} 匹配方式`}
                    value={rule.match}
                    onChange={(event) =>
                      replaceRule(ruleIndex, {
                        ...rule,
                        match: event.target.value as 'all' | 'any',
                      })
                    }
                  >
                    <option value="all">满足全部条件</option>
                    <option value="any">满足任一条件</option>
                  </select>
                </label>
                <button
                  type="button"
                  className="text-button danger"
                  onClick={() => onChange(rules.filter((_, index) => index !== ruleIndex))}
                >
                  删除规则
                </button>
              </div>
            </header>
            <div className="condition-section-title">
              <span>当</span>
              <small>{rule.match === 'all' ? '以下条件全部满足' : '以下条件任一满足'}</small>
            </div>
            <div className="condition-list">
              {rule.when.map((condition, conditionIndex) => {
                const update = (next: Partial<ConditionDraft>) =>
                  replaceRule(ruleIndex, {
                    ...rule,
                    when: rule.when.map((item, index) =>
                      index === conditionIndex ? { ...item, ...next } : item,
                    ),
                  });
                return (
                  <div className="condition-row" key={condition.id}>
                    <label>
                      <span>提取变量</span>
                      <select
                        required
                        aria-label={`规则 ${ruleIndex + 1} 条件 ${conditionIndex + 1} 字段`}
                        value={condition.field}
                        onChange={(event) => update({ field: event.target.value })}
                      >
                        <VariableOptions variables={variables} current={condition.field} />
                      </select>
                    </label>
                    <label>
                      <span>判断方式</span>
                      <select
                        aria-label={`规则 ${ruleIndex + 1} 条件 ${conditionIndex + 1} 运算符`}
                        value={condition.op}
                        onChange={(event) => {
                          const op = event.target.value as ConditionOperator;
                          update({
                            op,
                            ...(!variableValueOperators.has(op)
                              ? { valueMode: 'literal' as const }
                              : {}),
                          });
                        }}
                      >
                        {operators.map((operator) => (
                          <option key={operator} value={operator}>
                            {operatorLabels[operator]}
                          </option>
                        ))}
                      </select>
                    </label>
                    <div className="condition-comparison">
                      {noValueOperators.has(condition.op) ? (
                        <span className="condition-no-value">无需填写比较值</span>
                      ) : (
                        <>
                          {variableValueOperators.has(condition.op) && (
                            <label>
                              <span>比较来源</span>
                              <select
                                aria-label={`规则 ${ruleIndex + 1} 条件 ${conditionIndex + 1} 比较来源`}
                                value={condition.valueMode}
                                onChange={(event) =>
                                  update({ valueMode: event.target.value as ValueMode })
                                }
                              >
                                <option value="literal">固定值</option>
                                <option value="variable">另一个提取变量</option>
                              </select>
                            </label>
                          )}
                          {condition.valueMode === 'variable' &&
                          variableValueOperators.has(condition.op) ? (
                            <label>
                              <span>比较变量</span>
                              <select
                                required
                                aria-label={`规则 ${ruleIndex + 1} 条件 ${conditionIndex + 1} 比较变量`}
                                value={condition.valueFrom}
                                onChange={(event) => update({ valueFrom: event.target.value })}
                              >
                                <VariableOptions
                                  variables={variables}
                                  current={condition.valueFrom}
                                />
                              </select>
                            </label>
                          ) : (
                            <label
                              className={
                                listOperators.has(condition.op) ? 'condition-value-full' : ''
                              }
                            >
                              <span>{listOperators.has(condition.op) ? '比较列表' : '比较值'}</span>
                              <input
                                aria-label={`规则 ${ruleIndex + 1} 条件 ${conditionIndex + 1} 比较值`}
                                type={numericOperators.has(condition.op) ? 'number' : 'text'}
                                required={
                                  numericOperators.has(condition.op) ||
                                  listOperators.has(condition.op)
                                }
                                value={condition.value}
                                onChange={(event) => update({ value: event.target.value })}
                                placeholder={
                                  listOperators.has(condition.op)
                                    ? '多个值用逗号分隔'
                                    : '输入比较值'
                                }
                              />
                            </label>
                          )}
                          {caseOperators.has(condition.op) && (
                            <label className="condition-case">
                              <input
                                type="checkbox"
                                checked={condition.caseSensitive}
                                onChange={(event) =>
                                  update({ caseSensitive: event.target.checked })
                                }
                              />
                              区分大小写
                            </label>
                          )}
                        </>
                      )}
                    </div>
                    <button
                      type="button"
                      className="condition-remove"
                      aria-label={`删除规则 ${ruleIndex + 1} 条件 ${conditionIndex + 1}`}
                      disabled={rule.when.length === 1}
                      onClick={() =>
                        replaceRule(ruleIndex, {
                          ...rule,
                          when: rule.when.filter((_, index) => index !== conditionIndex),
                        })
                      }
                    >
                      ×
                    </button>
                  </div>
                );
              })}
            </div>
            <button
              type="button"
              className="condition-add"
              disabled={rule.when.length >= 10 || !variables.length}
              onClick={() =>
                replaceRule(ruleIndex, { ...rule, when: [...rule.when, newCondition(variables)] })
              }
            >
              <Icon name="plus" />
              添加条件
            </button>
            <div className="condition-section-title condition-then">
              <span>则</span>
              <small>修改用于消息构造的变量</small>
            </div>
            <div className="assignment-list">
              {rule.sets.map((change, changeIndex) => {
                const update = (next: Partial<AssignmentDraft>) =>
                  replaceRule(ruleIndex, {
                    ...rule,
                    sets: rule.sets.map((item, index) =>
                      index === changeIndex ? { ...item, ...next } : item,
                    ),
                  });
                const used = new Set(
                  rule.sets.filter((_, index) => index !== changeIndex).map((item) => item.field),
                );
                return (
                  <div className="assignment-row" key={change.id}>
                    <label>
                      <span>设置变量</span>
                      <select
                        required
                        aria-label={`规则 ${ruleIndex + 1} 赋值 ${changeIndex + 1} 字段`}
                        value={change.field}
                        onChange={(event) => update({ field: event.target.value })}
                      >
                        <VariableOptions
                          variables={variables.filter((variable) => !used.has(variable))}
                          current={change.field}
                        />
                      </select>
                    </label>
                    <label className="assignment-value">
                      <span>新值</span>
                      <input
                        aria-label={`规则 ${ruleIndex + 1} 赋值 ${changeIndex + 1} 新值`}
                        value={change.value}
                        onChange={(event) => update({ value: event.target.value })}
                        placeholder="可输入固定文本或插入变量"
                      />
                    </label>
                    <label>
                      <span>引用提取变量</span>
                      <select
                        aria-label={`规则 ${ruleIndex + 1} 赋值 ${changeIndex + 1} 插入变量`}
                        value=""
                        onChange={(event) => {
                          if (event.target.value)
                            update({ value: change.value + `{{${event.target.value}}}` });
                        }}
                      >
                        <option value="">插入变量…</option>
                        {variables.map((variable) => (
                          <option key={variable} value={variable}>
                            {variable}
                          </option>
                        ))}
                      </select>
                    </label>
                    <button
                      type="button"
                      className="condition-remove"
                      aria-label={`删除规则 ${ruleIndex + 1} 赋值 ${changeIndex + 1}`}
                      disabled={rule.sets.length === 1}
                      onClick={() =>
                        replaceRule(ruleIndex, {
                          ...rule,
                          sets: rule.sets.filter((_, index) => index !== changeIndex),
                        })
                      }
                    >
                      ×
                    </button>
                  </div>
                );
              })}
            </div>
            <button
              type="button"
              className="condition-add"
              disabled={rule.sets.length >= Math.min(10, variables.length) || !variables.length}
              onClick={() =>
                replaceRule(ruleIndex, {
                  ...rule,
                  sets: [
                    ...rule.sets,
                    newAssignment(
                      variables.filter(
                        (variable) => !rule.sets.some((change) => change.field === variable),
                      ),
                    ),
                  ],
                })
              }
            >
              <Icon name="plus" />
              添加赋值
            </button>
          </section>
        ))
      )}
      <button
        type="button"
        className="secondary condition-add-rule"
        disabled={rules.length >= 20 || !variables.length}
        onClick={addRule}
      >
        <Icon name="plus" />
        添加处理规则
      </button>
      {!variables.length && (
        <p className="webhook-rule-hint">请先在提取规则中定义有效变量，再添加条件处理规则。</p>
      )}
    </div>
  );
}

import { describe, it, expect } from 'vitest';
import { constructMessage, validateRules } from '../../worker/webhook';
import { exampleEvent } from '../../web/src/webhook-example';

const extract = { items: 'checks', service: 'service' };
function render(
  content: string,
  input: Record<string, unknown>,
  extra: Record<string, unknown> = {},
) {
  return constructMessage(validateRules(extract, { $version: 2, content, ...extra }), {
    service: 'orders',
    ...input,
  });
}

describe('versioned list templates', () => {
  it('renders objects, nested fields, indices and outside variables into one message', () => {
    expect(
      render(
        '{{service}}\n{{#each items}}{{@number}} ({{@index}}). {{item.name}} {{item.labels.status}} {{item.tags.0}} $service\n{{/each}}',
        {
          checks: [
            { name: '数据库', labels: { status: '正常' }, tags: ['db'] },
            { name: '缓存', labels: { status: '异常' }, tags: ['cache'] },
          ],
        },
      ),
    ).toEqual({ content: 'orders\n1 (0). 数据库 正常 db orders\n2 (1). 缓存 异常 cache orders\n' });
  });
  it('supports scalar lists and null without parsing inserted template text', () => {
    expect(
      render('{{#each items}}[{{item}}]{{/each}}', {
        checks: ['$service {{service}} {{/each}}', 1, false, null],
      }).content,
    ).toBe('[$service {{service}} {{/each}}][1][false][]');
    expect(
      render('{{#each items}}{{item.name}}{{/each}}', { checks: [{ name: null }] }).content,
    ).toBe('');
  });
  it('handles empty lists, adjacent loops and literal opening delimiters', () => {
    expect(
      render('before{{#each items}}{{item}}{{else}}none for {{service}}{{/each}}after', {
        checks: [],
      }).content,
    ).toBe('beforenone for ordersafter');
    expect(render('before{{#each items}}{{item}}{{/each}}after', { checks: [] }).content).toBe(
      'beforeafter',
    );
    expect(
      render('{{#each items}}{{item}}{{/each}}/{{#each items}}{{item}}{{/each}}', { checks: ['x'] })
        .content,
    ).toBe('x/x');
    expect(render('\\{{#each items}}literal\\{{/each}}', { checks: [] }).content).toBe(
      '{{#each items}}literal{{/each}}',
    );
  });
  it('retains legacy interpolation, JSON serialization and literal control tags', () => {
    const content = '{{#each items}}{{item.name}}{{/each}} $items $service';
    const rules = validateRules(extract, { content });
    expect(constructMessage(rules, { checks: [1, 2], service: '{{items}} & <text>' })).toEqual({
      content: '{{#each items}}{{item.name}}{{/each}} [1,2] {{items}} & <text>',
    });
    expect(render('{{items}}', { checks: [1, 2] }).content).toBe('[1,2]');
  });
  it('keeps condition semantics and protects loop sources from string assignments', () => {
    const conditions = [
      {
        when: [{ field: 'service', op: 'eq', value: 'orders' }],
        set: { service: '{{service}} ready' },
      },
    ];
    const rules = validateRules(
      extract,
      { $version: 2, content: '{{#each items}}$service:{{item}}{{/each}}' },
      conditions,
    );
    expect(constructMessage(rules, { checks: ['ok'], service: 'orders' }).content).toBe(
      'orders ready:ok',
    );
    expect(() =>
      validateRules(extract, { $version: 2, content: '{{#each items}}{{item}}{{/each}}' }, [
        { when: [{ field: 'service', op: 'not_empty' }], set: { items: '[]' } },
      ]),
    ).toThrow('不能修改循环来源变量');
  });
  it('distinguishes a root variable named item from the loop item', () => {
    const rules = validateRules(
      { item: 'outside', items: 'checks' },
      { $version: 2, content: '{{item}}:{{#each items}}{{item}}/$item{{/each}}' },
    );
    expect(constructMessage(rules, { outside: 'root', checks: ['local'] }).content).toBe(
      'root:local/root',
    );
  });
  it('bounds condition expansion before rendering and keeps its legacy tag semantics', () => {
    const condition = [
      { when: [{ field: 'service', op: 'not_empty' }], set: { service: '$service$service' } },
    ];
    const rules = validateRules(extract, { $version: 2, content: 'ok' }, condition);
    expect(() => constructMessage(rules, { checks: [], service: 'x'.repeat(8193) })).toThrow(
      '条件赋值的展开结果超过',
    );
    const literal = validateRules(extract, { $version: 2, content: '{{service}}' }, [
      {
        when: [{ field: 'service', op: 'not_empty' }],
        set: { service: '{{#each items}}$service{{/each}}' },
      },
    ]);
    expect(constructMessage(literal, { checks: [], service: '$service' }).content).toBe(
      '{{#each items}}$service{{/each}}',
    );
  });
  it.each([
    ['{{#each missing}}{{item}}{{/each}}', '未定义'],
    ['{{#each items}}{{#each items}}{{/each}}{{/each}}', '嵌套'],
    ['{{#each items}}', '缺少 {{/each}}'],
    ['{{/each}}', '缺少对应'],
    ['{{else}}', 'else'],
    ['{{#each items}}{{else}}{{else}}{{/each}}', 'else'],
    ['{{#each items}}{{else}}{{@number}}{{/each}}', '序号'],
    ['{{item.name}}', '当前项'],
    ['{{#each items}}{{else}}{{item.name}}{{/each}}', '当前项'],
    ['{{@index}}', '序号'],
    ['{{#each items}}{{item.constructor}}{{/each}}', '禁止'],
    ['{{#each items}}{{item.a.__proto__.x}}{{/each}}', '禁止'],
    ['{{#each items}}{{item.prototype}}{{/each}}', '禁止'],
    ['{{#each items}}{{item.name | upper}}{{/each}}', '路径无效'],
    ['{{#if service}}x{{/if}}', '不支持'],
    ['{{service', '未闭合'],
  ])('rejects invalid syntax: %s', (content, error) => {
    expect(() => validateRules(extract, { $version: 2, content })).toThrow(error);
  });
  it('reports template location and offending list item', () => {
    expect(() => validateRules(extract, { $version: 2, content: 'ok\n{{unknown}}' })).toThrow(
      '第 2 行第 1 列',
    );
    expect(() =>
      render('{{#each items}}{{item.name}}{{/each}}', { checks: [{ name: 'ok' }, {}] }),
    ).toThrow('循环 items 第 2 项缺少字段 item.name');
    expect(() => render('{{#each items}}{{item.toString}}{{/each}}', { checks: [{}] })).toThrow(
      '缺少字段',
    );
    expect(() => render('{{#each items}}{{item}}{{/each}}', { checks: '[1,2]' })).toThrow(
      '必须为数组',
    );
    expect(() => render('{{#each items}}{{item}}{{/each}}', {})).toThrow('缺少提取字段');
  });
  it('validates the explicit version and enforces syntax and iteration budgets', () => {
    for (const version of [1, 3, '2', null])
      expect(() => validateRules(extract, { $version: version, content: 'hello' })).toThrow(
        '$version',
      );
    expect(() => render('{{service}}'.repeat(1001), { checks: [] })).toThrow('1000');
    expect(() => render('{{#each items}}{{/each}}', { checks: Array(101).fill('') })).toThrow(
      '100 项',
    );
    const loop = '{{#each items}}{{/each}}';
    expect(() => render(loop.repeat(3), { checks: Array(100).fill('') })).toThrow('200 次');
    expect(() =>
      render(loop, { checks: Array(100).fill('') }, { description: loop, title: loop }),
    ).toThrow('200 次');
  });
  it('bounds expanded UTF-8 output by message field, including repeated non-loop variables', () => {
    expect(() =>
      render('{{#each items}}{{item}}{{/each}}', { checks: Array(100).fill('中'.repeat(60)) }),
    ).toThrow('16384');
    expect(() => render('ok', { checks: [] }, { title: '中'.repeat(86) })).toThrow('256');
    expect(() => render('ok', { checks: [] }, { description: '中'.repeat(2731) })).toThrow('8192');
    expect(() => render('ok', { checks: [] }, { url: 'x'.repeat(2049) })).toThrow('2048');
    expect(() =>
      render('{{service}}'.repeat(20), { checks: [], service: 'x'.repeat(1000) }),
    ).toThrow('16384');
    expect(render('x'.repeat(16384), { checks: [] }).content).toHaveLength(16384);
  });
  it('generates usable guide samples for list fields and numeric extraction paths', () => {
    const construct = {
      $version: 2,
      content: '{{#each items}}{{item.name}} {{item.labels.status}} {{item.tags.0}}{{/each}}',
    };
    const input = exampleEvent({
      extract_rule: JSON.stringify(extract),
      construct_rule: JSON.stringify(construct),
    });
    expect(input).toEqual({
      service: '示例service',
      checks: [{ name: '示例name', labels: { status: '示例status' }, tags: ['示例0'] }],
    });
    expect(() => constructMessage(validateRules(extract, construct), input)).not.toThrow();
    const legacy = exampleEvent({
      extract_rule: '{"text":"commits.0.message"}',
      construct_rule: '{"content":"$text"}',
    });
    expect(legacy).toEqual({ commits: [{ message: '示例text' }] });
    const aliases = { a: 'items', b: 'items', first: 'items.0.id' };
    const aliasTemplate = {
      $version: 2,
      content: '{{#each a}}{{item.name}}{{/each}}{{#each b}}{{item.status}}{{/each}}',
    };
    const sample = exampleEvent({
      extract_rule: JSON.stringify(aliases),
      construct_rule: JSON.stringify(aliasTemplate),
    });
    expect(sample).toEqual({
      items: [{ name: '示例name', status: '示例status', id: '示例first' }],
    });
    expect(() => constructMessage(validateRules(aliases, aliasTemplate), sample)).not.toThrow();
  });
});

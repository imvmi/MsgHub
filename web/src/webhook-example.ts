import { compileTemplate } from '../../worker/webhook-template';

function put(root: Record<string, unknown>, path: string[], value: unknown) {
  let current: Record<string, unknown> | unknown[] = root;
  for (const [index, key] of path.entries()) {
    if (['__proto__', 'constructor', 'prototype'].includes(key)) return;
    // Sparse, very large array indices cannot make a useful sample request.
    if (Array.isArray(current) && (!/^\d+$/.test(key) || Number(key) > 99)) return;
    const object = current as Record<string, unknown>;
    if (index === path.length - 1) {
      if (!Object.hasOwn(object, key)) object[key] = value;
      return;
    }
    if (!Object.hasOwn(object, key) || !object[key] || typeof object[key] !== 'object')
      object[key] = /^\d+$/.test(path[index + 1]!) ? [] : {};
    current = object[key] as Record<string, unknown>;
  }
}

export function exampleEvent(
  hook: { extract_rule: string; construct_rule: string } | undefined,
): Record<string, unknown> {
  if (!hook) return { event: 'build.completed', message: '部署成功' };
  const paths = JSON.parse(hook.extract_rule) as Record<string, string>;
  const construct = JSON.parse(hook.construct_rule) as Record<string, unknown>;
  const event: Record<string, unknown> = {},
    lists = new Map<string, Record<string, unknown>>();
  if (construct.$version === 2) {
    for (const field of ['title', 'description', 'content', 'url']) {
      if (typeof construct[field] !== 'string') continue;
      for (const node of compileTemplate(construct[field], paths, field)) {
        if (node.kind !== 'each') continue;
        const source = paths[node.name]!;
        const item = lists.get(source) ?? {};
        lists.set(source, item);
        for (const part of node.body)
          if (part.kind === 'item' && part.path.length)
            put(item, part.path, `示例${part.path.at(-1)}`);
      }
    }
  }
  for (const [path, item] of lists)
    put(event, path.split('.'), [Object.keys(item).length ? item : '示例项目']);
  for (const [name, path] of Object.entries(paths)) put(event, path.split('.'), `示例${name}`);
  return event;
}

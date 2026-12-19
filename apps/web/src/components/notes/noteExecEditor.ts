import {
  parseNoteExecVariants,
  type NoteExecUnit,
  type NoteExecVariant,
} from '@workbench/shared';

export type ExecConditionKey = 'any' | 'win' | 'mac' | 'linux';
export type ExecVariants = Partial<Record<ExecConditionKey, string>>;

const CONDITION_ORDER: ExecConditionKey[] = ['any', 'win', 'mac', 'linux'];

function lineOffsets(lines: string[]): number[] {
  const offsets: number[] = [];
  let acc = 0;
  for (const line of lines) {
    offsets.push(acc);
    acc += line.length + 1;
  }
  return offsets;
}

function rangeOf(body: string, variant: NoteExecVariant): { start: number; end: number } {
  const lines = body.split('\n');
  const offsets = lineOffsets(lines);
  const start = offsets[variant.startLine] ?? 0;
  const end =
    variant.endLine < lines.length ? offsets[variant.endLine] - 1 : body.length;
  return { start, end: Math.max(start, end) };
}

/** 生成一条「注释 + 可读块」；代码单元包一层语言围栏 */
function blockText(unit: NoteExecUnit, condition: ExecConditionKey, content: string): string {
  const attrs = [`id=${unit.id}`, `condition=platform:${condition}`];
  if (unit.kind === 'code') attrs.push(`lang=${unit.language ?? 'shell'}`);
  else {
    attrs.push(`entity=${unit.kind}:${unit.entityId ?? ''}`);
    // 记录实体名称快照，供列表/结构化编辑展示与「可能过期」比对
    if (unit.entityName) attrs.push(`name="${unit.entityName.replace(/"/g, '')}"`);
  }
  const head = `<!-- wb-exec ${attrs.join(' ')} -->`;
  if (unit.kind === 'code') {
    return `${head}\n\`\`\`${unit.language ?? 'shell'}\n${content}\n\`\`\``;
  }
  // 实体可读块以空行为边界：写入前去掉空行，避免块外残留正文
  const body = content
    .split('\n')
    .filter((line) => line.trim() !== '')
    .join('\n');
  return body ? `${head}\n${body}` : head;
}

function removeRange(body: string, start: number, end: number): string {
  const before = body.slice(0, start).replace(/\n+$/, '');
  const after = body.slice(end).replace(/^\n+/, '');
  if (!before.trim()) return after;
  if (!after.trim()) return before;
  return `${before}\n\n${after}`;
}

/** 在指定字符偏移处插入独立块（前后各留一个空行；偏移越界自动收敛） */
function insertAt(body: string, offset: number, text: string): string {
  const pos = Math.max(0, Math.min(offset, body.length));
  const before = body.slice(0, pos).replace(/\s+$/, '');
  const after = body.slice(pos).replace(/^\s+/, '');
  if (!before) return after ? `${text}\n\n${after}` : text;
  if (!after) return `${before}\n\n${text}`;
  return `${before}\n\n${text}\n\n${after}`;
}

/**
 * 写入/更新执行单元的所有平台变体。
 * 已存在同 id 的块时原位替换（块外正文逐字不变）；
 * 新块在 offset 指定时插入到光标处，否则追加到末尾。
 */
export function upsertExecUnit(
  body: string,
  unit: NoteExecUnit,
  variants: ExecVariants,
  offset?: number,
): string {
  const { variants: scanned } = parseNoteExecVariants(body);
  const sameId = scanned
    .filter((v) => v.id === unit.id)
    .sort((a, b) => a.startLine - b.startLine);

  const blocks = CONDITION_ORDER.filter((key) => variants[key] !== undefined).map((key) =>
    blockText(unit, key, (variants[key] ?? '').replace(/\s+$/, '')),
  );
  const nextText = blocks.join('\n\n');

  if (sameId.length === 0) {
    if (!nextText) return body;
    if (offset !== undefined) return insertAt(body, offset, nextText);
    const base = body.replace(/\s+$/, '');
    return base ? `${base}\n\n${nextText}` : nextText;
  }

  const ranges = sameId.map((v) => rangeOf(body, v));
  const start = ranges[0].start;
  const end = ranges[ranges.length - 1].end;
  const before = body.slice(0, start).replace(/\n+$/, '');
  const after = body.slice(end).replace(/^\n+/, '');
  if (!nextText) {
    if (!before.trim()) return after;
    if (!after.trim()) return before;
    return `${before}\n\n${after}`;
  }
  const head = before ? `${before}\n\n` : '';
  const tail = after ? `\n\n${after}` : '';
  return `${head}${nextText}${tail}`;
}

/** 实体单元插入时的可读正文（名称 / 描述 / 步骤标题；离开应用仍可读） */
export function materializeEntityBody(
  name: string,
  description?: string,
  steps?: string[],
): string {
  // 解析器以空行作为实体可读块边界：物化内容保持紧凑（无空行）
  const lines = [`### ${name}`];
  if (description && description.trim()) lines.push(description.trim());
  const titles = (steps ?? []).map((s) => s.trim()).filter(Boolean);
  for (const title of titles) lines.push(`- ${title}`);
  return lines.join('\n');
}

/** 删除某执行单元的全部平台变体 */
export function removeExecUnit(body: string, unitId: string): string {
  const { variants } = parseNoteExecVariants(body);
  const targets = variants
    .filter((v) => v.id === unitId)
    .sort((a, b) => b.startLine - a.startLine);
  let next = body;
  for (const variant of targets) {
    const range = rangeOf(next, variant);
    next = removeRange(next, range.start, range.end);
  }
  return next;
}

/** 读取某执行单元各平台内容（代码单元取围栏正文；实体单元取可读块） */
export function listExecUnitVariants(body: string, unitId: string): ExecVariants {
  const { variants } = parseNoteExecVariants(body);
  const lines = body.split('\n');
  const out: ExecVariants = {};
  for (const variant of variants) {
    if (variant.id !== unitId) continue;
    const key = variant.condition;
    if (variant.kind === 'code') {
      out[key] = variant.code ?? '';
    } else {
      out[key] = lines
        .slice(variant.startLine + 1, variant.endLine)
        .join('\n')
        .trim();
    }
  }
  return out;
}

/**
 * 预览渲染用：去掉 `<!-- wb-exec ... -->` 机器注释行（只影响显示，不改正文源码）。
 * 注释可能跨行，这里按整块匹配 `<!-- ... -->` 并移除。
 */
export function stripExecComments(body: string): string {
  return body.replace(/^[ \t]*<!--\s*wb-exec\b[\s\S]*?-->[ \t]*\r?\n?/gm, '');
}

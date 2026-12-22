/**
 * 笔记编辑器纯函数：快捷工具栏的文本变换与嵌入围栏生成。
 * 不依赖 React，便于单测。
 */

export type NoteEditorAction =
  | 'h1'
  | 'h2'
  | 'h3'
  | 'bold'
  | 'italic'
  | 'strike'
  | 'code'
  | 'quote'
  | 'ul'
  | 'ol'
  | 'task'
  | 'table'
  | 'link'
  | 'divider'
  | 'codeblock'
  | 'math'
  | 'mathblock'
  | 'sup'
  | 'sub'
  | 'comb';

export interface TextSelection {
  start: number;
  end: number;
}

export interface EditResult {
  text: string;
  /** 变换后应恢复的光标/选区（用于写回 textarea） */
  selection: TextSelection;
}

const TABLE_TEMPLATE = ['| 列 1 | 列 2 | 列 3 |', '| --- | --- | --- |', '|  |  |  |', '|  |  |  |'].join('\n');

const PLACEHOLDER: Partial<Record<NoteEditorAction, string>> = {
  bold: '加粗文字',
  italic: '斜体文字',
  strike: '删除线',
  code: '代码',
  link: '链接文字',
};

function normalize(sel: TextSelection): TextSelection {
  return sel.start <= sel.end ? sel : { start: sel.end, end: sel.start };
}

/** 包裹选区（无选区时插入占位文字并选中，便于直接输入覆盖） */
function wrap(text: string, sel: TextSelection, before: string, after: string, placeholder: string): EditResult {
  const { start, end } = normalize(sel);
  const inner = text.slice(start, end) || placeholder;
  const next = `${text.slice(0, start)}${before}${inner}${after}${text.slice(end)}`;
  const innerStart = start + before.length;
  return { text: next, selection: { start: innerStart, end: innerStart + inner.length } };
}

/** 选区覆盖的整行范围（不含首尾换行符） */
function lineRange(text: string, sel: TextSelection): TextSelection {
  const { start, end } = normalize(sel);
  return {
    start: text.lastIndexOf('\n', Math.max(0, start - 1)) + 1,
    end: text.indexOf('\n', end) < 0 ? text.length : text.indexOf('\n', end),
  };
}

/** 逐行加前缀；若所选行已全部带该前缀则整体移除（切换语义） */
function toggleLinePrefix(text: string, sel: TextSelection, prefix: string): EditResult {
  const range = lineRange(text, sel);
  const lines = text.slice(range.start, range.end).split('\n');
  const filled = lines.filter((line) => line.trim().length > 0);
  const allPrefixed = filled.length > 0 && filled.every((line) => line.startsWith(prefix));
  const nextLines = lines.map((line) => {
    if (!line.trim()) return line;
    return allPrefixed ? line.slice(prefix.length) : prefix + line;
  });
  const block = nextLines.join('\n');
  return {
    text: text.slice(0, range.start) + block + text.slice(range.end),
    selection: { start: range.start, end: range.start + block.length },
  };
}

/** 有序列表：按行编号，已全部编号时移除 */
function toggleOrderedList(text: string, sel: TextSelection): EditResult {
  const range = lineRange(text, sel);
  const lines = text.slice(range.start, range.end).split('\n');
  const filled = lines.filter((line) => line.trim().length > 0);
  const allNumbered = filled.length > 0 && filled.every((line) => /^\d+\.\s/.test(line));
  let index = 0;
  const nextLines = lines.map((line) => {
    if (!line.trim()) return line;
    if (allNumbered) return line.replace(/^\d+\.\s/, '');
    index += 1;
    return `${index}. ${line}`;
  });
  const block = nextLines.join('\n');
  return {
    text: text.slice(0, range.start) + block + text.slice(range.end),
    selection: { start: range.start, end: range.start + block.length },
  };
}

/** 插入独立块，并保证前后各留一个空行 */
function insertBlock(text: string, sel: TextSelection, block: string): EditResult {
  const { start, end } = normalize(sel);
  const before = text.slice(0, start);
  const after = text.slice(end);
  const lead = before === '' || before.endsWith('\n\n') ? '' : before.endsWith('\n') ? '\n' : '\n\n';
  const trail = after === '' || after.startsWith('\n\n') ? '' : after.startsWith('\n') ? '\n' : '\n\n';
  const inserted = `${lead}${block}${trail}`;
  const caret = start + inserted.length;
  return { text: before + inserted + after, selection: { start: caret, end: caret } };
}

/** 代码块：有选区时用围栏包裹所选内容（按整行块级包裹）；无选区时插入空代码块并把光标放在块内 */
function codeBlock(text: string, sel: TextSelection): EditResult {
  const { start, end } = normalize(sel);
  if (end > start) {
    const range = lineRange(text, sel);
    const selected = text.slice(range.start, range.end);
    const before = text.slice(0, range.start);
    const after = text.slice(range.end);
    const lead = before === '' || before.endsWith('\n\n') ? '' : before.endsWith('\n') ? '\n' : '\n\n';
    const trail = after === '' || after.startsWith('\n\n') ? '' : after.startsWith('\n') ? '\n' : '\n\n';
    const next = `${before}${lead}\`\`\`\n${selected}\n\`\`\`${trail}${after}`;
    const contentStart = before.length + lead.length + 4;
    return { text: next, selection: { start: contentStart, end: contentStart + selected.length } };
  }
  // 无选区：插入空代码块，光标落在围栏内空行
  const before = text.slice(0, start);
  const after = text.slice(end);
  const lead = before === '' || before.endsWith('\n\n') ? '' : before.endsWith('\n') ? '\n' : '\n\n';
  const trail = after === '' || after.startsWith('\n\n') ? '' : after.startsWith('\n') ? '\n' : '\n\n';
  const caret = before.length + lead.length + 4;
  return {
    text: `${before}${lead}\`\`\`\n\n\`\`\`${trail}${after}`,
    selection: { start: caret, end: caret },
  };
}

/** 块级公式：选区内容作为公式体，光标选中公式体便于直接改写 */
function mathBlock(text: string, sel: TextSelection): EditResult {
  const { start, end } = normalize(sel);
  const body = text.slice(start, end) || 'E = mc^2';
  const block = `$$\n${body}\n$$`;
  const res = insertBlock(text, sel, block);
  const bodyStart = res.selection.start - block.length + 3;
  return { text: res.text, selection: { start: bodyStart, end: bodyStart + body.length } };
}

/** 上标 / 下标：包成 `$底数^{}` / `$底数_{}`，光标落在花括号内 */
function scriptWrap(text: string, sel: TextSelection, mark: '^' | '_'): EditResult {
  const { start, end } = normalize(sel);
  const base = text.slice(start, end) || 'x';
  const snippet = `$${base}${mark}{}`;
  const next = text.slice(0, start) + snippet + text.slice(end);
  const caret = start + base.length + 3;
  return { text: next, selection: { start: caret, end: caret } };
}

/** 排列组合：插入 `$A_{n}^{m}$` 并选中下标 n，便于直接替换 */
function combination(text: string, sel: TextSelection): EditResult {
  const { start, end } = normalize(sel);
  const snippet = '$A_{n}^{m}$';
  const next = text.slice(0, start) + snippet + text.slice(end);
  return { text: next, selection: { start: start + 4, end: start + 5 } };
}

/** 快捷工具栏动作：返回变换后的正文与选区 */
export function applyEditorAction(text: string, sel: TextSelection, action: NoteEditorAction): EditResult {
  switch (action) {
    case 'h1':
      return toggleLinePrefix(text, sel, '# ');
    case 'h2':
      return toggleLinePrefix(text, sel, '## ');
    case 'h3':
      return toggleLinePrefix(text, sel, '### ');
    case 'bold':
      return wrap(text, sel, '**', '**', PLACEHOLDER.bold!);
    case 'italic':
      return wrap(text, sel, '*', '*', PLACEHOLDER.italic!);
    case 'strike':
      return wrap(text, sel, '~~', '~~', PLACEHOLDER.strike!);
    case 'code':
      return wrap(text, sel, '`', '`', PLACEHOLDER.code!);
    case 'quote':
      return toggleLinePrefix(text, sel, '> ');
    case 'ul':
      return toggleLinePrefix(text, sel, '- ');
    case 'ol':
      return toggleOrderedList(text, sel);
    case 'task':
      return toggleLinePrefix(text, sel, '- [ ] ');
    case 'table':
      return insertBlock(text, sel, TABLE_TEMPLATE);
    case 'link':
      return wrap(text, sel, '[', '](https://)', PLACEHOLDER.link!);
    case 'divider':
      return insertBlock(text, sel, '---');
    case 'codeblock':
      return codeBlock(text, sel);
    case 'math':
      return wrap(text, sel, '$', '$', 'x^2');
    case 'mathblock':
      return mathBlock(text, sel);
    case 'sup':
      return scriptWrap(text, sel, '^');
    case 'sub':
      return scriptWrap(text, sel, '_');
    case 'comb':
      return combination(text, sel);
    default:
      return { text, selection: sel };
  }
}

/** 生成工具 / 流水线嵌入围栏（与 embedParser 的键值格式一致） */
export function embedFence(kind: 'tool' | 'pipeline', id: string, name: string): string {
  return ['```wb-' + kind, `id=${id}`, `name=${name}`, '```'].join('\n');
}

/** 把嵌入围栏插入光标处 */
export function insertEmbed(
  text: string,
  sel: TextSelection,
  kind: 'tool' | 'pipeline',
  id: string,
  name: string,
): EditResult {
  return insertBlock(text, sel, embedFence(kind, id, name));
}

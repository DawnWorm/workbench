import type { NoteColorKey, NoteSearchHit, NoteSummary } from '@workbench/shared';
import { stripForkFences } from '@workbench/shared';
import type { NoteMeta } from '../store/store.js';

/** 检索文档：元数据 + 正文（由调用方读文件后传入） */
export interface NoteSearchDoc {
  meta: NoteMeta;
  body: string;
}

/** 命中处前后各取多少字符 */
const CONTEXT = 40;
/** 片段长度上限 */
const SNIPPET_MAX = 160;

/** 元数据 → 列表摘要（去掉正文文件名等 Store 内部字段） */
function toSummary(meta: NoteMeta): NoteSummary {
  const summary: NoteSummary = {
    id: meta.id,
    name: meta.name,
    description: meta.description,
    color: meta.color,
    favorite: meta.favorite,
    pinned: meta.pinned,
    notebookId: meta.notebookId,
    sortOrder: meta.sortOrder,
    createdAt: meta.createdAt,
    updatedAt: meta.updatedAt,
  };
  if (meta.executable) summary.executable = true;
  return summary;
}

/** 生成正文命中片段与片段内相对区间（工作台检索复用） */
export function buildSnippet(
  body: string,
  bodyLower: string,
  keyword: string,
): { text: string; ranges: Array<[number, number]> } {
  const first = bodyLower.indexOf(keyword);
  let start = Math.max(0, first - CONTEXT);
  let end = Math.min(body.length, first + keyword.length + CONTEXT);
  if (end - start > SNIPPET_MAX) end = start + SNIPPET_MAX;
  // 保证 start/end 落在字符边界（slice 本身按 UTF-16 单元，与 indexOf 一致）
  if (start > end) start = end;

  const text = body.slice(start, end);
  const lower = bodyLower.slice(start, end);
  const ranges: Array<[number, number]> = [];
  let from = 0;
  for (;;) {
    const idx = lower.indexOf(keyword, from);
    if (idx < 0) break;
    ranges.push([idx, idx + keyword.length]);
    from = idx + keyword.length;
  }
  return { text, ranges };
}

/**
 * 笔记检索纯函数：大小写不敏感子串匹配，返回命中字段、正文片段与得分。
 * 不依赖 Store / 文件系统，便于单测。
 */
export function searchNotes(
  docs: NoteSearchDoc[],
  q: string,
  color?: NoteColorKey,
  limit = 200,
): NoteSearchHit[] {
  const keyword = q.trim().toLowerCase();
  if (!keyword) return [];

  const hits: NoteSearchHit[] = [];
  for (const doc of docs) {
    // 颜色筛选：未标识颜色的笔记永不被颜色筛选命中
    if (color !== undefined && doc.meta.color !== color) continue;

    const matchedFields: NoteSearchHit['matchedFields'] = [];
    let score = 0;

    const name = doc.meta.name.toLowerCase();
    if (name === keyword) {
      matchedFields.push('name');
      score = Math.max(score, 100);
    } else if (name.includes(keyword)) {
      matchedFields.push('name');
      score = Math.max(score, 90);
    }
    if (doc.meta.description.toLowerCase().includes(keyword)) {
      matchedFields.push('description');
      score = Math.max(score, 70);
    }
    // 派生（fork）快照内容不参与检索匹配与片段（避免命令 / 路径污染结果）
    const searchBody = stripForkFences(doc.body);
    const bodyLower = searchBody.toLowerCase();
    let snippet: NoteSearchHit['snippet'];
    if (bodyLower.includes(keyword)) {
      matchedFields.push('body');
      score = Math.max(score, 50);
      snippet = buildSnippet(searchBody, bodyLower, keyword);
    }
    if (matchedFields.length === 0) continue;

    const hit: NoteSearchHit = { note: toSummary(doc.meta), matchedFields, score };
    if (snippet) hit.snippet = snippet;
    hits.push(hit);
  }

  hits.sort(
    (a, b) =>
      b.score - a.score ||
      Number(Boolean(b.note.pinned)) - Number(Boolean(a.note.pinned)) ||
      (a.note.sortOrder ?? 0) - (b.note.sortOrder ?? 0),
  );
  return hits.slice(0, limit);
}

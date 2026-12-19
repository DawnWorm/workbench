import { pinyin } from 'pinyin-pro';
import {
  parseSearchQuery,
  type HealthCheck,
  type Pipeline,
  type SearchActionKind,
  type SearchQueryTerm,
  type Step,
  type WorkbenchHit,
} from '@workbench/shared';
import type { NoteMeta, Store } from '../store/store.js';
import type { NoteFileService } from '../services/note.file.service.js';
import { buildSnippet } from '../services/note.search.service.js';

type MatchedField = WorkbenchHit['matchedFields'][number];

/** 检索文档：实体元数据 + 惰性正文（脚本 / 笔记正文），避免为未命中内容的实体读文件 */
export interface WorkbenchDoc {
  entity: WorkbenchHit['entity'];
  id: string;
  name: string;
  description: string;
  aliases?: string[];
  category?: string;
  risk?: WorkbenchHit['risk'];
  actions: SearchActionKind[];
  content?: () => string | undefined;
}

/** 每个实体最多返回条数（§5.2 组内 top N） */
const WORKBENCH_LIMIT = 30;

const PINYIN_OPTS = { toneType: 'none' as const, type: 'array' as const };
const PINYIN_INITIALS = { pattern: 'first' as const, toneType: 'none' as const, type: 'array' as const };

function pinyinOf(text: string): string {
  return pinyin(text, PINYIN_OPTS).join('').toLowerCase();
}

function initialsOf(text: string): string {
  return pinyin(text, PINYIN_INITIALS).join('').toLowerCase();
}

function stepText(step: Step): string {
  const variants = Object.values(step.variants ?? {}).flatMap((v) => [v.command, v.cwd, v.entry]);
  return [step.name, step.command, step.cwd, ...variants].filter(Boolean).join(' ');
}

function pipelineText(pipeline: Pipeline | undefined): string {
  return (pipeline?.steps ?? []).map(stepText).join('\n');
}

function healthText(list: HealthCheck[]): string {
  return list.map((h) => h.target).join(' ');
}

/** 单个查询词与实体的匹配：返回命中字段与得分（-1 视为不命中） */
function matchTerm(
  term: SearchQueryTerm,
  doc: WorkbenchDoc,
  getContent: () => string,
): { fields: MatchedField[]; score: number; matchedContent: boolean } | null {
  const q = term.text.trim().toLowerCase();
  if (!q) return null;

  const fields: MatchedField[] = [];
  let score = -1;
  let matchedContent = false;
  const add = (field: MatchedField, value: number) => {
    if (!fields.includes(field)) fields.push(field);
    score = Math.max(score, value);
  };

  const name = doc.name.toLowerCase();
  if (name === q) add('name', 100);
  else if (name.includes(q)) add('name', 90);

  if ((doc.aliases ?? []).some((a) => a.toLowerCase().includes(q))) add('alias', 85);

  const category = (doc.category ?? '').toLowerCase();
  if (category) {
    if (category === q) add('category', 84);
    else if (category.includes(q)) add('category', 82);
  }

  if (doc.description.toLowerCase().includes(q)) add('description', 70);

  const content = getContent().toLowerCase();
  if (content && content.includes(q)) {
    add('content', 50);
    matchedContent = true;
  }

  // 拼音只作用于裸输入；双引号精确短语不触发（§5.1 拼音边界）
  if (!term.phrase) {
    const full = pinyinOf(doc.name);
    if (full === q || full.includes(q)) add('name', 80);
    const initials = initialsOf(doc.name);
    if (initials === q || initials.includes(q)) add('name', 75);
    if (category) {
      const catFull = pinyinOf(doc.category ?? '');
      if (catFull === q || catFull.includes(q)) add('category', 74);
      const catInitials = initialsOf(doc.category ?? '');
      if (catInitials === q || catInitials.includes(q)) add('category', 72);
    }
    // 描述拼音代价较高：仅在其他字段都没命中时兜底
    if (score < 0) {
      const descInitials = initialsOf(doc.description);
      if (descInitials.includes(q)) add('description', 50);
    }
  }

  return score < 0 ? null : { fields, score, matchedContent };
}

/**
 * 工作台实体检索纯函数（四类实体共用）。
 * 语义：空格 = AND；双引号 = 精确短语（不拆词、不触发拼音）；每个词在名称/别名/分类/描述/内容中任一命中即算命中。
 */
export function searchWorkbenchDocs(docs: WorkbenchDoc[], q: string, limit = WORKBENCH_LIMIT): WorkbenchHit[] {
  const terms = parseSearchQuery(q);
  if (terms.length === 0) return [];

  const hits: WorkbenchHit[] = [];
  for (const doc of docs) {
    const fields = new Set<MatchedField>();
    let score = 0;
    let contentText: string | undefined;
    let snippetTerm: string | undefined;
    let matched = true;

    for (const term of terms) {
      const res = matchTerm(term, doc, () => (contentText ??= doc.content?.() ?? ''));
      if (!res) {
        matched = false;
        break;
      }
      score += res.score;
      for (const f of res.fields) fields.add(f);
      if (res.matchedContent && snippetTerm === undefined) snippetTerm = term.text;
    }
    if (!matched) continue;

    const hit: WorkbenchHit = {
      source: 'workbench',
      entity: doc.entity,
      id: doc.id,
      name: doc.name,
      description: doc.description,
      matchedFields: [...fields],
      score,
      actions: doc.actions,
    };
    if (doc.category) hit.category = doc.category;
    if (doc.risk) hit.risk = doc.risk;
    // 笔记正文命中给片段；脚本类内容命中只给字段标注，不回传大段脚本
    if (snippetTerm !== undefined && doc.entity === 'note' && contentText) {
      hit.snippet = buildSnippet(contentText, contentText.toLowerCase(), snippetTerm.toLowerCase());
    }
    hits.push(hit);
  }

  hits.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
  return hits.slice(0, limit);
}

// ============================================================
// Store 数据 → 检索文档
// ============================================================

export class WorkbenchSearchService {
  constructor(
    private readonly store: Store,
    private readonly files: NoteFileService,
  ) {}

  search(q: string, entities?: string[]): WorkbenchHit[] {
    if (!q.trim()) return [];
    const allow = new Set(
      entities && entities.length > 0 ? entities : ['module', 'tool', 'pipeline', 'note'],
    );
    const docs: WorkbenchDoc[] = [];

    if (allow.has('module')) {
      docs.push(
        ...this.store.listModules().map((m) => ({
          entity: 'module' as const,
          id: m.id,
          name: m.name,
          description: m.description,
          aliases: m.aliases,
          category: m.category,
          actions: ['preview', 'open', 'execute'] as SearchActionKind[],
          content: () =>
            [pipelineText(m.start), pipelineText(m.stop), healthText(m.healthChecks), m.openUrl]
              .filter(Boolean)
              .join('\n'),
        })),
      );
    }

    if (allow.has('tool')) {
      docs.push(
        ...this.store.listTools().map((t) => {
          const bookmark = t.bookmark;
          const file = t.file;
          const app = t.app;
          const actions: SearchActionKind[] =
            t.type === 'command'
              ? ['preview', 'open', 'execute']
              : t.type === 'bookmark'
                ? ['preview', 'openUrl']
                : ['preview', 'open'];
          return {
            entity: 'tool' as const,
            id: t.id,
            name: t.name,
            description: t.description,
            aliases: t.aliases,
            category: t.category,
            risk: t.risk,
            actions,
            content: () =>
              [
                pipelineText(t.command?.start),
                pipelineText(t.command?.stop),
                (t.command?.params ?? []).map((p) => [p.name, p.label, p.description].filter(Boolean).join(' ')).join('\n'),
                file?.path,
                file?.openWith,
                app?.appId,
                app?.displayName,
                bookmark?.url,
                bookmark?.browser,
                bookmark?.folder,
              ]
                .filter(Boolean)
                .join('\n'),
          };
        }),
      );
    }

    if (allow.has('pipeline')) {
      docs.push(
        ...this.store.listPipelines().map((p) => ({
          entity: 'pipeline' as const,
          id: p.id,
          name: p.name,
          description: p.description,
          category: p.category,
          risk: p.risk,
          actions: ['preview', 'open', 'execute'] as SearchActionKind[],
          content: () =>
            p.steps
              .map((step) =>
                [
                  step.name,
                  step.scripts
                    .map((s) => [s.label, s.toolId, s.step ? stepText(s.step) : ''].filter(Boolean).join(' '))
                    .join('\n'),
                ].join('\n'),
              )
              .join('\n'),
        })),
      );
    }

    if (allow.has('note')) {
      const notebooks = new Map(this.store.listNotebooks().map((nb) => [nb.id, nb.name]));
      docs.push(
        ...this.store.listNotes().map((meta: NoteMeta) => ({
          entity: 'note' as const,
          id: meta.id,
          name: meta.name,
          description: meta.description,
          category: meta.notebookId ? notebooks.get(meta.notebookId) : undefined,
          actions: (meta.executable ? ['preview', 'open', 'execute'] : ['preview', 'open']) as SearchActionKind[],
          content: () => this.files.read(meta.file) ?? '',
        })),
      );
    }

    return searchWorkbenchDocs(docs, q);
  }
}

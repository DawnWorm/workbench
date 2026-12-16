import { pinyin } from 'pinyin-pro';
import type { Module, PipelineDef, Tool, SearchResultItem } from '@workbench/shared';

/**
 * 搜索服务：精确 / 模糊 / 拼音（全拼 + 首字母）匹配。
 * 语义匹配（L3）通过 SearchProvider 接口预留，后续可插拔 embedding 实现。
 */
export interface SearchProvider {
  search(q: string, modules: Module[], tools: Tool[], pipelines?: PipelineDef[]): SearchResultItem[];
}

export class LocalSearchProvider implements SearchProvider {
  search(q: string, modules: Module[], tools: Tool[], pipelines: PipelineDef[] = []): SearchResultItem[] {
    const query = q.trim().toLowerCase();
    if (!query) return [];

    const results: SearchResultItem[] = [];
    for (const m of modules) {
      const score = this.matchScore(query, m.name, m.description, m.aliases, m.category);
      if (score >= 0) {
        results.push({
          kind: 'module',
          id: m.id,
          name: m.name,
          description: m.description,
          score,
          matchedBy: this.matchedBy(query, m.name, m.category),
        });
      }
    }
    for (const t of tools) {
      const score = this.matchScore(query, t.name, t.description, t.aliases, t.category);
      if (score >= 0) {
        results.push({
          kind: 'tool',
          id: t.id,
          name: t.name,
          description: t.description,
          score,
          matchedBy: this.matchedBy(query, t.name, t.category),
        });
      }
    }
    for (const p of pipelines) {
      const score = this.matchScore(query, p.name, p.description, [], p.category);
      if (score >= 0) {
        results.push({
          kind: 'pipeline',
          id: p.id,
          name: p.name,
          description: p.description,
          score,
          matchedBy: this.matchedBy(query, p.name, p.category),
        });
      }
    }
    return results.sort((a, b) => b.score - a.score);
  }

  private matchedBy(
    query: string,
    name: string,
    category?: string,
  ): SearchResultItem['matchedBy'] {
    if (name.toLowerCase() === query) return 'exact';
    if (name.toLowerCase().includes(query)) return 'fuzzy';
    // 分类命中：归为 fuzzy（名称不含但分类包含）
    if (category && category.toLowerCase().includes(query)) return 'fuzzy';
    return 'pinyin';
  }

  /** 返回匹配得分，-1 表示不匹配 */
  private matchScore(
    query: string,
    name: string,
    description: string,
    aliases: string[],
    category?: string,
  ): number {
    const n = name.toLowerCase();
    const d = description.toLowerCase();
    const a = aliases.map((x) => x.toLowerCase()).join(' ');
    const c = (category ?? '').toLowerCase();

    // 精确
    if (n === query) return 100;
    // 名称包含
    if (n.includes(query)) return 90;
    // 别名包含
    if (a.includes(query)) return 85;
    // 分类精确 / 包含（略高于描述：分类是用户主动维护的强语义标签）
    if (c && c === query) return 84;
    if (c && c.includes(query)) return 82;
    // 描述包含
    if (d.includes(query)) return 70;

    // 拼音全拼
    const fullPinyin = pinyin(name, { toneType: 'none', type: 'array' }).join('').toLowerCase();
    if (fullPinyin === query || fullPinyin.includes(query)) return 80;

    // 拼音首字母
    const initials = pinyin(name, { pattern: 'first', toneType: 'none', type: 'array' })
      .join('')
      .toLowerCase();
    if (initials === query || initials.includes(query)) return 75;

    // 分类拼音（全拼 + 首字母），支持搜「yule」/「yl」命中「娱乐」
    if (c) {
      const catFull = pinyin(category!, { toneType: 'none', type: 'array' })
        .join('')
        .toLowerCase();
      if (catFull === query || catFull.includes(query)) return 74;
      const catInitials = pinyin(category!, { pattern: 'first', toneType: 'none', type: 'array' })
        .join('')
        .toLowerCase();
      if (catInitials === query || catInitials.includes(query)) return 72;
    }

    // 描述拼音首字母
    const descInitials = pinyin(description, { pattern: 'first', toneType: 'none', type: 'array' })
      .join('')
      .toLowerCase();
    if (descInitials.includes(query)) return 50;

    return -1;
  }
}

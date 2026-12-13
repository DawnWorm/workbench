/** 分组/排序工具：置顶优先 + 分类分组 */

interface Sortable {
  pinned?: boolean;
  category?: string;
  sortOrder?: number;
}

/** 排序：置顶在前，其余按 sortOrder（稳定） */
export function sortByPinned<T extends Sortable>(items: T[]): T[] {
  return [...items].sort((a, b) => {
    const p = Number(Boolean(b.pinned)) - Number(Boolean(a.pinned));
    if (p !== 0) return p;
    return (a.sortOrder ?? 0) - (b.sortOrder ?? 0);
  });
}

export interface Group<T> {
  key: string;
  /** 分类名（未分类为 ''） */
  label: string;
  uncategorized?: boolean;
  items: T[];
}

/**
 * 按分类分组。
 * @param categoryOrder 自定义分类顺序（'' 表示未分类）；未列出的分类排在后面
 * @param respectPinned 是否让置顶项排组内最前（拖拽排序时传 false，保证所见即所得）
 */
export function groupByCategory<T extends Sortable>(
  items: T[],
  opts: { categoryOrder?: string[]; respectPinned?: boolean; uncategorizedLabel?: string } = {},
): Group<T>[] {
  const { categoryOrder = [], respectPinned = true, uncategorizedLabel = '未分类' } = opts;

  const map = new Map<string, T[]>();
  for (const item of items) {
    const cat = item.category?.trim() || '';
    if (!map.has(cat)) map.set(cat, []);
    map.get(cat)!.push(item);
  }

  // 分类排序：先按自定义顺序，未列出的按首次出现顺序追加
  const keys = [...map.keys()];
  const ordered = [
    ...categoryOrder.filter((c) => map.has(c)),
    ...keys.filter((c) => !categoryOrder.includes(c)),
  ];

  return ordered.map((cat) => {
    const list = map.get(cat)!;
    const sorted = respectPinned
      ? sortByPinned(list)
      : [...list].sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0));
    return cat === ''
      ? { key: '__none__', label: uncategorizedLabel, uncategorized: true, items: sorted }
      : { key: `cat:${cat}`, label: cat, items: sorted };
  });
}

/** 是否存在任何分类（决定是否启用分组视图） */
export function hasAnyCategory(items: Sortable[]): boolean {
  return items.some((i) => i.category?.trim());
}

/** 将分组结果铺平成全局序号（用于持久化） */
export function flattenOrder<T extends { id: string }>(groups: Group<T>[]): Record<string, number> {
  const order: Record<string, number> = {};
  let idx = 0;
  for (const g of groups) {
    for (const item of g.items) order[item.id] = idx++;
  }
  return order;
}

/** 从分组结果提取分类顺序（'' 代表未分类） */
export function categoryOrderOf<T>(groups: Group<T>[]): string[] {
  return groups.map((g) => (g.uncategorized ? '' : g.label));
}

/** 组内移动：把 fromId 拖到 toId 的位置（仅同组生效，返回新分组数组） */
export function moveItemWithinGroup<T extends { id: string }>(
  groups: Group<T>[],
  groupKey: string,
  fromId: string,
  toId: string,
): Group<T>[] {
  if (fromId === toId) return groups;
  return groups.map((g) => {
    if (g.key !== groupKey) return g;
    const from = g.items.findIndex((i) => i.id === fromId);
    const to = g.items.findIndex((i) => i.id === toId);
    if (from < 0 || to < 0) return g;
    const items = [...g.items];
    const [moved] = items.splice(from, 1);
    items.splice(to, 0, moved);
    return { ...g, items };
  });
}

/** 组间移动：把 fromKey 组拖到 toKey 组的位置 */
export function moveGroup<T>(
  groups: Group<T>[],
  fromKey: string,
  toKey: string,
): Group<T>[] {
  if (fromKey === toKey) return groups;
  const from = groups.findIndex((g) => g.key === fromKey);
  const to = groups.findIndex((g) => g.key === toKey);
  if (from < 0 || to < 0) return groups;
  const next = [...groups];
  const [moved] = next.splice(from, 1);
  next.splice(to, 0, moved);
  return next;
}

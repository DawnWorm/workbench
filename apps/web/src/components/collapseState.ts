/** 分类分组折叠状态：按 scope（tools / modules / pipelines / notes）独立持久化，避免互相影响 */
export type CollapsedMap = Record<string, boolean>;

/** 读取指定页面的折叠状态；默认空对象（全部展开） */
export function loadCollapsed(scope: 'tools' | 'modules' | 'pipelines' | 'notes'): CollapsedMap {
  try {
    return JSON.parse(localStorage.getItem(`wb:collapsed:${scope}`) ?? '{}');
  } catch {
    return {};
  }
}

/** 保存指定页面的折叠状态 */
export function saveCollapsed(
  scope: 'tools' | 'modules' | 'pipelines' | 'notes',
  state: CollapsedMap,
): void {
  localStorage.setItem(`wb:collapsed:${scope}`, JSON.stringify(state));
}

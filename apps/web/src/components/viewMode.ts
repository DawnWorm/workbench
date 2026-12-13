/** 视图模式：卡片 / 列表 */
export type ViewMode = 'card' | 'list';

/** 每页独立存储，避免模块页切换影响工具页 */
export function loadViewMode(scope: string, defaultMode: ViewMode = 'card'): ViewMode {
  const v = localStorage.getItem(`wb:view-mode:${scope}`);
  return v === 'list' || v === 'card' ? v : defaultMode;
}

export function saveViewMode(scope: string, mode: ViewMode): void {
  localStorage.setItem(`wb:view-mode:${scope}`, mode);
}

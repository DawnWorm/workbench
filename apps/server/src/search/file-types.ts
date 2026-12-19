import type { SearchTypeGroup } from '@workbench/shared';

/** 扩展名 → 类型组（设计与 §7.3 抽取器注册表一致） */
const TEXT_EXTS = new Set([
  'txt', 'md', 'markdown', 'rst', 'log', 'csv', 'tsv', 'ini', 'conf', 'cfg', 'properties',
]);
const CODE_EXTS = new Set([
  'ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'json', 'yaml', 'yml', 'toml', 'xml', 'html', 'htm',
  'css', 'scss', 'less', 'vue', 'svelte', 'py', 'go', 'rs', 'java', 'kt', 'c', 'h', 'cpp', 'hpp',
  'cs', 'rb', 'php', 'sh', 'bash', 'zsh', 'fish', 'ps1', 'bat', 'cmd', 'sql', 'graphql', 'proto',
]);
const PDF_EXTS = new Set(['pdf']);
const OFFICE_EXTS = new Set(['docx', 'xlsx', 'pptx']);
const IMAGE_EXTS = new Set(['png', 'jpg', 'jpeg', 'webp', 'bmp', 'tif', 'tiff']);
const CODE_NAMES = new Set(['dockerfile', 'makefile', 'gemfile', 'rakefile']);

/** 小写、不含点的扩展名 */
export function extOf(name: string): string {
  const idx = name.lastIndexOf('.');
  if (idx <= 0) return '';
  return name.slice(idx + 1).toLowerCase();
}

/** 文件所属类型组；未知扩展名返回 undefined */
export function groupOfFile(name: string): SearchTypeGroup | undefined {
  const base = name.toLowerCase();
  if (CODE_NAMES.has(base)) return 'code';
  const ext = extOf(name);
  if (TEXT_EXTS.has(ext)) return 'text';
  if (CODE_EXTS.has(ext)) return 'code';
  if (PDF_EXTS.has(ext)) return 'pdf';
  if (OFFICE_EXTS.has(ext)) return 'office';
  if (IMAGE_EXTS.has(ext)) return 'image';
  return undefined;
}

export function isTextLikeGroup(group: SearchTypeGroup): boolean {
  return group === 'text' || group === 'code';
}

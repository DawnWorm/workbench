import fs from 'node:fs';
import path from 'node:path';
import {
  DEFAULT_SEARCH_INDEX_CONFIG,
  DEFAULT_SEARCH_SETTINGS,
  SEARCH_TYPE_GROUPS,
  type SearchIndexConfig,
  type SearchSettings,
  type SearchTypeGroup,
} from '@workbench/shared';
import { ValidationError } from '../errors.js';

/** 数值范围（设计 §4.1） */
const LIMITS = {
  maxTextBytes: { min: 64 * 1024, max: 20 * 1024 * 1024, label: '文本/代码文件上限' },
  maxDocBytes: { min: 1 * 1024 * 1024, max: 500 * 1024 * 1024, label: 'PDF/Office 文件上限' },
  ocrMaxPages: { min: 1, max: 200, label: 'OCR 页数上限' },
  maxFiles: { min: 1000, max: 1_000_000, label: '索引文件数上限' },
} as const;

const EXCLUDE_MAX_ITEMS = 200;
const EXCLUDE_MAX_CHARS = 200;

function asRecord(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new ValidationError(`${label}格式无效`);
  }
  return value as Record<string, unknown>;
}

function asBoolean(value: unknown, label: string, fallback: boolean): boolean {
  if (value === undefined) return fallback;
  if (typeof value !== 'boolean') throw new ValidationError(`${label}必须是布尔值`);
  return value;
}

function asInteger(value: unknown, label: string, fallback: number, range: { min: number; max: number }): number {
  if (value === undefined) return fallback;
  if (typeof value !== 'number' || !Number.isFinite(value) || !Number.isInteger(value)) {
    throw new ValidationError(`${label}必须是整数`);
  }
  if (value < range.min || value > range.max) {
    throw new ValidationError(`${label}需在 ${range.min}–${range.max} 之间`);
  }
  return value;
}

/** 规范化绝对路径：去尾部分隔符；根目录保持原样 */
function normalizeAbsoluteDir(raw: string): string {
  const resolved = path.resolve(raw);
  const parsed = path.parse(resolved);
  if (parsed.root === resolved) return resolved;
  return resolved.replace(/[\\/]+$/, '');
}

function isRootPath(p: string): boolean {
  return path.parse(p).root === p;
}

/** 去重 + 移除被父目录包含的子目录（排序后前缀判定） */
function dedupeAndPruneNested(dirs: string[]): string[] {
  const unique = [...new Set(dirs)].sort((a, b) => a.length - b.length || a.localeCompare(b));
  const kept: string[] = [];
  for (const dir of unique) {
    const inside = kept.some((parent) => {
      if (dir === parent) return true;
      const prefix = parent.endsWith(path.sep) ? parent : parent + path.sep;
      return dir.startsWith(prefix);
    });
    if (!inside) kept.push(dir);
  }
  return kept;
}

/** 校验并规范化 `Settings.search`；缺省字段回落到默认值 */
export function normalizeSearchSettings(input: unknown): SearchSettings {
  const raw = asRecord(input, '查找设置');
  const indexRaw = raw.index === undefined ? {} : asRecord(raw.index, '索引清单');

  const contentEnabled = asBoolean(raw.contentEnabled, '本机内容检索开关', false);
  const autoRefresh = asBoolean(raw.autoRefresh, '周期性扫描开关', false);

  // Everything CLI 手动关联（仅 Windows 使用）：绝对路径且文件存在；空字符串视为清除
  const everythingRaw = raw.everythingPath;
  let everythingPath: string | undefined;
  if (everythingRaw !== undefined) {
    if (typeof everythingRaw !== 'string') throw new ValidationError('Everything 程序路径必须是字符串');
    const trimmed = everythingRaw.trim();
    if (trimmed) {
      if (!path.isAbsolute(trimmed)) {
        throw new ValidationError(`Everything 程序路径必须是绝对路径: ${trimmed}`);
      }
      let stat: fs.Stats;
      try {
        stat = fs.statSync(trimmed);
      } catch {
        throw new ValidationError(`Everything 程序不存在: ${trimmed}`);
      }
      if (!stat.isFile()) throw new ValidationError(`Everything 程序不是文件: ${trimmed}`);
      everythingPath = trimmed;
    }
  }

  // 类型组：枚举内、去重、按固定顺序；必须非空
  const typeGroupsRaw = indexRaw.typeGroups;
  let typeGroups: SearchTypeGroup[];
  if (typeGroupsRaw === undefined) {
    typeGroups = [...DEFAULT_SEARCH_INDEX_CONFIG.typeGroups];
  } else {
    if (!Array.isArray(typeGroupsRaw)) throw new ValidationError('文件类型必须是数组');
    const picked = new Set<SearchTypeGroup>();
    for (const item of typeGroupsRaw) {
      if (typeof item !== 'string' || !(SEARCH_TYPE_GROUPS as readonly string[]).includes(item)) {
        throw new ValidationError(`未知的文件类型: ${String(item)}`);
      }
      picked.add(item as SearchTypeGroup);
    }
    if (picked.size === 0) throw new ValidationError('至少需要启用一种文件类型');
    typeGroups = SEARCH_TYPE_GROUPS.filter((g) => picked.has(g));
  }

  const ocr = asBoolean(indexRaw.ocr, 'OCR 开关', DEFAULT_SEARCH_INDEX_CONFIG.ocr);
  if (!ocr && typeGroups.includes('image')) {
    throw new ValidationError('图片文字类型需要先开启 OCR');
  }

  // 排除规则：禁止绝对路径与 `..`，长度/数量受限
  const excludesRaw = indexRaw.excludes;
  let excludes: string[] = [];
  if (excludesRaw !== undefined) {
    if (!Array.isArray(excludesRaw)) throw new ValidationError('排除规则必须是数组');
    if (excludesRaw.length > EXCLUDE_MAX_ITEMS) {
      throw new ValidationError(`排除规则最多 ${EXCLUDE_MAX_ITEMS} 条`);
    }
    for (const item of excludesRaw) {
      if (typeof item !== 'string') throw new ValidationError('排除规则必须是字符串');
      const rule = item.trim();
      if (!rule) continue;
      if (rule.length > EXCLUDE_MAX_CHARS) {
        throw new ValidationError(`单条排除规则不能超过 ${EXCLUDE_MAX_CHARS} 个字符`);
      }
      if (path.isAbsolute(rule) || /^[A-Za-z]:[\\/]/.test(rule)) {
        throw new ValidationError(`排除规则不能是绝对路径: ${rule}`);
      }
      if (rule.split(/[\\/]+/).includes('..')) {
        throw new ValidationError(`排除规则不能包含 ..: ${rule}`);
      }
      excludes.push(rule);
    }
    excludes = [...new Set(excludes)];
  }

  // 默认检索目录：绝对路径、存在且为目录、非根目录
  const dirsRaw = raw.defaultDirs;
  let defaultDirs: string[] = [];
  if (dirsRaw !== undefined) {
    if (!Array.isArray(dirsRaw)) throw new ValidationError('默认检索目录必须是数组');
    for (const item of dirsRaw) {
      if (typeof item !== 'string' || !item.trim()) throw new ValidationError('默认检索目录不能为空');
      const dir = normalizeAbsoluteDir(item.trim());
      if (!path.isAbsolute(dir)) throw new ValidationError(`默认检索目录必须是绝对路径: ${item}`);
      if (isRootPath(dir)) throw new ValidationError('不能把文件系统根目录加入检索范围');
      let stat: fs.Stats;
      try {
        stat = fs.statSync(dir);
      } catch {
        throw new ValidationError(`默认检索目录不存在: ${dir}`);
      }
      if (!stat.isDirectory()) throw new ValidationError(`默认检索目录不是文件夹: ${dir}`);
      defaultDirs.push(dir);
    }
    defaultDirs = dedupeAndPruneNested(defaultDirs);
  }

  const index: SearchIndexConfig = {
    typeGroups,
    ocr,
    excludes,
    maxTextBytes: asInteger(
      indexRaw.maxTextBytes,
      LIMITS.maxTextBytes.label,
      DEFAULT_SEARCH_INDEX_CONFIG.maxTextBytes,
      LIMITS.maxTextBytes,
    ),
    maxDocBytes: asInteger(
      indexRaw.maxDocBytes,
      LIMITS.maxDocBytes.label,
      DEFAULT_SEARCH_INDEX_CONFIG.maxDocBytes,
      LIMITS.maxDocBytes,
    ),
    ocrMaxPages: asInteger(
      indexRaw.ocrMaxPages,
      LIMITS.ocrMaxPages.label,
      DEFAULT_SEARCH_INDEX_CONFIG.ocrMaxPages,
      LIMITS.ocrMaxPages,
    ),
    maxFiles: asInteger(
      indexRaw.maxFiles,
      LIMITS.maxFiles.label,
      DEFAULT_SEARCH_INDEX_CONFIG.maxFiles,
      LIMITS.maxFiles,
    ),
  };

  return { defaultDirs, contentEnabled, autoRefresh, everythingPath, index };
}

/** 读取时补齐默认值（不做存在性校验，避免已删除目录把设置读崩） */
export function withSearchDefaults(settings: { search?: SearchSettings }): SearchSettings {
  const search = settings.search;
  if (!search) {
    return {
      defaultDirs: [...DEFAULT_SEARCH_SETTINGS.defaultDirs],
      contentEnabled: DEFAULT_SEARCH_SETTINGS.contentEnabled,
      autoRefresh: DEFAULT_SEARCH_SETTINGS.autoRefresh,
      index: { ...DEFAULT_SEARCH_INDEX_CONFIG, typeGroups: [...DEFAULT_SEARCH_INDEX_CONFIG.typeGroups], excludes: [] },
    };
  }
  return {
    defaultDirs: [...search.defaultDirs],
    contentEnabled: search.contentEnabled,
    // 旧版本持久化数据可能缺该字段，读取时回退默认（默认关闭）
    autoRefresh: search.autoRefresh ?? false,
    everythingPath: search.everythingPath,
    index: {
      ...DEFAULT_SEARCH_INDEX_CONFIG,
      ...search.index,
      typeGroups: [...search.index.typeGroups],
      excludes: [...search.index.excludes],
    },
  };
}

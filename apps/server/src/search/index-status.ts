import {
  manifestFingerprint,
  type IndexStatus,
  type SearchSettings,
  type Settings,
} from '@workbench/shared';
import { withSearchDefaults } from '../services/search.settings.js';

/** 已配置 = 有默认目录且有启用类型（§9.1 unconfigured 判定） */
export function isSearchConfigured(search: SearchSettings): boolean {
  return search.defaultDirs.length > 0 && search.index.typeGroups.length > 0;
}

/** 清单指纹：与建库时写入 meta 的值同源，用于 stale 判定 */
export function searchManifestFingerprint(search: SearchSettings): string {
  return manifestFingerprint({
    dirs: search.defaultDirs,
    typeGroups: search.index.typeGroups,
    excludes: search.index.excludes,
    ocr: search.index.ocr,
    maxTextBytes: search.index.maxTextBytes,
    maxDocBytes: search.index.maxDocBytes,
    ocrMaxPages: search.index.ocrMaxPages,
    maxFiles: search.index.maxFiles,
  });
}

/**
 * 索引状态骨架（S2）：尚无 IndexManager 时按设置推导初始状态。
 * 内容索引建立/重建接入后，由 manager 覆盖 serving / 进度 / 体积等字段。
 */
export function deriveIndexStatus(settings: Settings): IndexStatus {
  const search = withSearchDefaults(settings);
  const configured = isSearchConfigured(search);
  const state = !search.contentEnabled ? 'disabled' : configured ? 'not_built' : 'unconfigured';
  return {
    state,
    serving: false,
    servingVersion: null,
    filesIndexed: 0,
    sizeBytes: 0,
    manifestFingerprint: configured ? searchManifestFingerprint(search) : null,
    ocr: { available: false, pending: 0, done: 0 },
  };
}

import type { BackupBatchDeleteResult, BackupListResult } from '@workbench/shared';
import { api } from './client';

/** 删除备份（最近删除）相关接口 */
export const backupsApi = {
  list: () => api.get<BackupListResult>('/api/backups'),
  restore: (file: string) =>
    api.post<Record<string, unknown>>(`/api/backups/${encodeURIComponent(file)}/restore`, {}),
  batchDelete: (files: string[]) =>
    api.post<BackupBatchDeleteResult>('/api/backups/batch-delete', { files }),
};

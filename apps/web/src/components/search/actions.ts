import type { NavigateFunction } from 'react-router-dom';
import type { AppHit, NoteExecRequiredParam, PipelineRequiredParam, Tool, WorkbenchHit } from '@workbench/shared';
import { api } from '../../api/client';
import { notify } from '../NoticeHost';

type Translate = (key: string, vars?: Record<string, string | number>) => string;

export interface ActionContext {
  navigate: NavigateFunction;
  t: Translate;
}

export async function openLocalFile(path: string): Promise<void> {
  // 打开类交互不重试：避免 5xx 时重复拉起应用
  await api.post('/api/search/files/open', { path }, { noRetry: true });
}

export async function revealLocalPath(path: string): Promise<void> {
  await api.post('/api/search/files/reveal', { path }, { noRetry: true });
}

export async function openInstalledApp(app: AppHit): Promise<void> {
  await api.post('/api/search/apps/open', { appId: app.appId }, { noRetry: true });
}

/**
 * 工作台实体执行（§6.1）：
 * - 需要用户参数的条目跳到详情页执行（不在此处重复参数弹窗）
 * - 工具命令 / 模块启动 / 流水线运行 / 笔记执行复用现有 API
 */
export async function executeWorkbenchAction(hit: WorkbenchHit, ctx: ActionContext): Promise<void> {
  const { navigate, t } = ctx;

  if (hit.entity === 'tool') {
    const tool = await api.get<Tool>(`/api/tools/${hit.id}`);
    const ask = (tool.command?.params ?? []).filter((p) => p.mode === 'user');
    if (tool.type === 'command' && ask.length > 0) {
      navigate(`/tools?focus=${encodeURIComponent(hit.id)}`);
      notify(t('search.needParams'), 'warning');
      return;
    }
    const res = await api.post<{ ok: boolean; message: string; runId?: string }>(
      `/api/tools/${hit.id}/execute`,
      undefined,
      { noRetry: true },
    );
    notify(`${hit.name}: ${res.message}`, res.ok === false ? 'error' : 'success');
    return;
  }

  if (hit.entity === 'module') {
    await api.post(`/api/modules/${hit.id}/start`);
    notify(t('search.executed', { name: hit.name }), 'success');
    return;
  }

  if (hit.entity === 'pipeline') {
    const params = await api.get<PipelineRequiredParam[]>(`/api/pipelines/${hit.id}/params`);
    if (params.length > 0) {
      navigate(`/pipelines?focus=${encodeURIComponent(hit.id)}`);
      notify(t('search.needParams'), 'warning');
      return;
    }
    const res = await api.post<{ runId: string }>(`/api/pipelines/${hit.id}/execute`, { args: {} });
    navigate(`/pipelines/${hit.id}/runs/${res.runId}`);
    return;
  }

  // note：需要参数的笔记跳到笔记页走现有参数弹窗
  const params = await api.get<NoteExecRequiredParam[]>(`/api/notes/${hit.id}/exec/params`);
  if (params.length > 0) {
    navigate(`/notes?focus=${encodeURIComponent(hit.id)}`);
    notify(t('search.needParams'), 'warning');
    return;
  }
  await api.post(`/api/notes/${hit.id}/exec`, {}, { noRetry: true });
  notify(t('search.executed', { name: hit.name }), 'success');
}

export async function openWithOptions(path: string): Promise<Array<{ id: string; label: string }>> {
  const res = await api.get<{ options: Array<{ id: string; label: string }> }>(
    `/api/search/files/open-with?path=${encodeURIComponent(path)}`,
    { noRetry: true },
  );
  return res.options;
}

export async function chooseOpenWith(path: string, optionId: string): Promise<void> {
  await api.post('/api/search/files/open-with', { path, optionId }, { noRetry: true });
}

export function copyText(text: string): Promise<void> {
  return navigator.clipboard.writeText(text);
}

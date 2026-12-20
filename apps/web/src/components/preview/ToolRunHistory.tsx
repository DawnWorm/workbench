import { useCallback, useEffect, useState, type MouseEvent } from 'react';
import type { ToolRunRecord, ToolRunStatus } from '@workbench/shared';
import { api } from '../../api/client';
import { translateSys, useI18n } from '../../i18n';
import { IconCaret, IconLog, IconRefresh } from '../Icons';
import { LogPopover, type LogPopoverAnchor } from '../LogPopover';

interface RunLog {
  log: string;
  truncated: boolean;
}

interface LogPopoverState {
  runId: string;
  title: string;
  error?: string;
  anchor: LogPopoverAnchor;
}

function statusKey(status: ToolRunStatus): string {
  return status === 'succeeded' ? 'done' : status;
}

/** 毫秒 → 人读耗时（秒 / 分秒 / 时分） */
function formatDuration(ms: number, t: (key: string, params?: Record<string, string | number>) => string): string {
  if (!Number.isFinite(ms) || ms < 0) return '—';
  const totalSec = Math.round(ms / 1000);
  if (totalSec < 60) return t('pipelineRun.durSec', { s: totalSec });
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  if (min < 60) return t('pipelineRun.durMin', { m: min, s: sec });
  return t('pipelineRun.durHour', { h: Math.floor(min / 60), m: min % 60 });
}

/**
 * 工具预览页内的执行记录：历史列表（时间 / 状态 / 耗时）+ 展开明细
 * （退出码、错误、实际脚本），完整输出日志按需在悬浮窗中查看。
 */
export function ToolRunHistory({
  toolId,
  hideTitle = false,
}: {
  toolId: string;
  /** 在独立弹窗中展示时隐藏内嵌标题，只保留刷新图标 */
  hideTitle?: boolean;
}) {
  const { t } = useI18n();
  const [runs, setRuns] = useState<ToolRunRecord[] | null>(null);
  const [error, setError] = useState<string | undefined>(undefined);
  const [loading, setLoading] = useState(false);
  const [openRunId, setOpenRunId] = useState<string | null>(null);
  const [logs, setLogs] = useState<Record<string, RunLog>>({});
  const [logPopover, setLogPopover] = useState<LogPopoverState | null>(null);
  const [logLoading, setLogLoading] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(undefined);
    try {
      setRuns(await api.get<ToolRunRecord[]>(`/api/tools/${toolId}/runs?limit=20`));
    } catch (e) {
      setError((e as Error).message);
      setRuns([]);
    } finally {
      setLoading(false);
    }
  }, [toolId]);

  useEffect(() => {
    void load();
  }, [load]);

  const toggleRun = (runId: string) => {
    setLogPopover(null);
    setOpenRunId((current) => (current === runId ? null : runId));
  };

  const openLog = async (run: ToolRunRecord, e: MouseEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    if (logPopover?.runId === run.id) {
      setLogPopover(null);
      return;
    }
    const rect = e.currentTarget.getBoundingClientRect();
    setLogPopover({
      runId: run.id,
      title: new Date(run.startedAt).toLocaleString(),
      error: run.error,
      anchor: { top: rect.top, bottom: rect.bottom, right: rect.right },
    });
    if (logs[run.id]) return;
    setLogLoading(true);
    try {
      const result = await api.get<RunLog>(`/api/tools/runs/${run.id}/log`);
      setLogs((prev) => ({ ...prev, [run.id]: result }));
    } catch (e2) {
      setError((e2 as Error).message);
    } finally {
      setLogLoading(false);
    }
  };

  const statusLabel = (status: ToolRunStatus) =>
    t(`pipelineRun.status${status[0].toUpperCase()}${status.slice(1)}`);

  const popoverLog = logPopover ? logs[logPopover.runId] : undefined;

  return (
    <div className="run-history">
      <div className={`run-history-head ${hideTitle ? 'no-title' : ''}`}>
        {!hideTitle && (
          <span className="preview-section-title">
            {t('toolRun.history')}{runs ? ` · ${runs.length}` : ''}
          </span>
        )}
        <button
          className="btn secondary small icon"
          onClick={() => void load()}
          title={t('toolRun.refresh')}
          aria-label={t('toolRun.refresh')}
        >
          <IconRefresh size={15} />
        </button>
      </div>

      {error && <div className="form-error">{error}</div>}

      {loading && runs === null ? (
        <div className="field-hint">{t('common.loading')}</div>
      ) : !runs || runs.length === 0 ? (
        <div className="field-hint">{t('toolRun.historyEmpty')}</div>
      ) : (
        <div className="run-history-list">
          {runs.map((run) => {
            const open = openRunId === run.id;
            const duration = run.endedAt ? run.endedAt - run.startedAt : 0;
            return (
              <div className={`run-history-item ${open ? 'open' : ''}`} key={run.id}>
                <button
                  type="button"
                  className="run-history-row"
                  onClick={() => toggleRun(run.id)}
                  aria-expanded={open}
                >
                  <span className={`exec-dot exec-dot-${statusKey(run.status)}`} aria-hidden="true" />
                  <span className="run-history-time">{new Date(run.startedAt).toLocaleString()}</span>
                  <span className={`exec-status exec-status-${statusKey(run.status)}`}>{statusLabel(run.status)}</span>
                  <span className="run-history-meta">
                    {run.endedAt ? formatDuration(duration, t) : ''}
                    {run.exitCode !== undefined ? ` · ${t('pipelineRun.exitCode', { code: run.exitCode })}` : ''}
                  </span>
                  <IconCaret size={13} className={`group-chevron ${open ? '' : 'collapsed'}`} />
                </button>

                {open && (
                  <div className="run-history-detail">
                    <div className="run-history-meta-row">
                      <span>{t('pipelineRun.startedAt')}：{new Date(run.startedAt).toLocaleString()}</span>
                      {run.endedAt && <span>{t('pipelineRun.endedAt')}：{new Date(run.endedAt).toLocaleString()}</span>}
                      <span>{t('pipelineRun.duration')}：{formatDuration(duration, t)}</span>
                      {run.exitCode !== undefined && (
                        <span>{t('pipelineRun.exitCode', { code: run.exitCode })}</span>
                      )}
                    </div>

                    {run.error && <div className="form-error">{translateSys(run.error)}</div>}

                    {run.script && (
                      <div>
                        <div className="run-history-script-label">{t('toolRun.script')}</div>
                        <pre className="log-view">{run.script}</pre>
                      </div>
                    )}

                    <div>
                      <button
                        type="button"
                        className={`run-log-btn ${logPopover?.runId === run.id ? 'active' : ''}`}
                        title={t('toolRun.output')}
                        aria-label={t('toolRun.output')}
                        aria-expanded={logPopover?.runId === run.id}
                        onClick={(e) => void openLog(run, e)}
                      >
                        <IconLog size={14} />
                      </button>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {logPopover && (
        <LogPopover
          anchor={logPopover.anchor}
          title={logPopover.title}
          scripts={
            popoverLog
              ? [{ scriptId: logPopover.runId, label: t('toolRun.output'), log: popoverLog.log, truncated: popoverLog.truncated }]
              : undefined
          }
          loading={logLoading && !popoverLog}
          error={logPopover.error}
          onClose={() => setLogPopover(null)}
        />
      )}
    </div>
  );
}

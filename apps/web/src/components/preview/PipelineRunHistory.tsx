import { useCallback, useEffect, useState, type MouseEvent } from 'react';
import type { PipelineRun, PipelineRunStatus, PipelineStepRun, PipelineUnitStatus } from '@workbench/shared';
import { api } from '../../api/client';
import { useI18n } from '../../i18n';
import { IconCaret, IconLog, IconRefresh } from '../Icons';
import { LogPopover, type LogPopoverAnchor } from '../LogPopover';

interface StepLogs {
  scripts: { scriptId: string; label: string; log: string; truncated: boolean }[];
}

interface LogPopoverState {
  runId: string;
  stepId: string;
  title: string;
  error?: string;
  anchor: LogPopoverAnchor;
}

function statusKey(status: PipelineRunStatus | PipelineUnitStatus): string {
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
 * 流水线预览页内的执行记录：历史列表（时间 / 成功状态）+ 点击展开明细
 * （步骤状态、耗时、退出码）。步骤日志按需点击图标，在悬浮窗中查看。
 */
export function PipelineRunHistory({
  pipelineId,
  hideTitle = false,
}: {
  pipelineId: string;
  /** 在独立弹窗中展示时隐藏内嵌标题，只保留刷新图标 */
  hideTitle?: boolean;
}) {
  const { t } = useI18n();
  const [runs, setRuns] = useState<PipelineRun[] | null>(null);
  const [error, setError] = useState<string | undefined>(undefined);
  const [loading, setLoading] = useState(false);
  const [openRunId, setOpenRunId] = useState<string | null>(null);
  const [logs, setLogs] = useState<Record<string, StepLogs>>({});
  const [logPopover, setLogPopover] = useState<LogPopoverState | null>(null);
  const [logLoading, setLogLoading] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(undefined);
    try {
      setRuns(await api.get<PipelineRun[]>(`/api/pipelines/${pipelineId}/runs?limit=20`));
    } catch (e) {
      setError((e as Error).message);
      setRuns([]);
    } finally {
      setLoading(false);
    }
  }, [pipelineId]);

  useEffect(() => {
    void load();
  }, [load]);

  const toggleRun = (runId: string) => {
    setLogPopover(null);
    setOpenRunId((current) => (current === runId ? null : runId));
  };

  const openStepLogs = async (run: PipelineRun, step: PipelineStepRun, e: MouseEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    const same = logPopover?.runId === run.id && logPopover?.stepId === step.stepId;
    if (same) {
      setLogPopover(null);
      return;
    }
    const rect = e.currentTarget.getBoundingClientRect();
    const title = `${step.index + 1}. ${step.name || '—'}`;
    const error = step.error || (run.status === 'failed' ? run.error : undefined);
    setLogPopover({
      runId: run.id,
      stepId: step.stepId,
      title,
      error,
      anchor: { top: rect.top, bottom: rect.bottom, right: rect.right },
    });
    const key = `${run.id}:${step.stepId}`;
    if (logs[key]) return;
    setLogLoading(true);
    try {
      const result = await api.get<StepLogs>(`/api/pipelines/runs/${run.id}/steps/${step.stepId}/logs`);
      setLogs((prev) => ({ ...prev, [key]: result }));
    } catch (e2) {
      setError((e2 as Error).message);
    } finally {
      setLogLoading(false);
    }
  };

  const runLabel = (status: PipelineRunStatus) => t(`pipelineRun.run${status[0].toUpperCase()}${status.slice(1)}`);
  const stepLabel = (status: PipelineUnitStatus) => t(`pipelineRun.status${status[0].toUpperCase()}${status.slice(1)}`);

  const popoverLogs = logPopover ? logs[`${logPopover.runId}:${logPopover.stepId}`] : undefined;

  return (
    <div className="run-history">
      <div className={`run-history-head ${hideTitle ? 'no-title' : ''}`}>
        {!hideTitle && (
          <span className="preview-section-title">
            {t('pipelineRun.history')}{runs ? ` · ${runs.length}` : ''}
          </span>
        )}
        <button
          className="btn secondary small icon"
          onClick={() => void load()}
          title={t('pipelineRun.refresh')}
          aria-label={t('pipelineRun.refresh')}
        >
          <IconRefresh size={15} />
        </button>
      </div>

      {error && <div className="form-error">{error}</div>}

      {loading && runs === null ? (
        <div className="field-hint">{t('common.loading')}</div>
      ) : !runs || runs.length === 0 ? (
        <div className="field-hint">{t('pipelineRun.historyEmpty')}</div>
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
                  <span className={`exec-status exec-status-${statusKey(run.status)}`}>{runLabel(run.status)}</span>
                  <span className="run-history-meta">
                    {t('pipelineRun.stepCount', { count: run.totalSteps })}
                    {run.endedAt ? ` · ${formatDuration(duration, t)}` : ''}
                  </span>
                  <IconCaret size={13} className={`group-chevron ${open ? '' : 'collapsed'}`} />
                </button>

                {open && (
                  <div className="run-history-detail">
                    <div className="run-history-meta-row">
                      <span>{t('pipelineRun.startedAt')}：{new Date(run.startedAt).toLocaleString()}</span>
                      {run.endedAt && <span>{t('pipelineRun.endedAt')}：{new Date(run.endedAt).toLocaleString()}</span>}
                      <span>{t('pipelineRun.duration')}：{formatDuration(duration, t)}</span>
                      {run.interrupted && <span className="exec-error">{t('pipelineRun.interrupted')}</span>}
                    </div>

                    <div className="run-history-steps">
                      {run.steps.map((step) => {
                        const stepDuration = step.startedAt && step.endedAt ? step.endedAt - step.startedAt : 0;
                        const isOpen = logPopover?.runId === run.id && logPopover?.stepId === step.stepId;
                        return (
                          <div className="run-history-step" key={step.stepId}>
                            <div className="run-history-step-head">
                              <span className={`exec-dot exec-dot-${statusKey(step.status)}`} aria-hidden="true" />
                              <span className="run-history-step-name">{step.index + 1}. {step.name || '—'}</span>
                              <span className="run-history-step-status">{stepLabel(step.status)}</span>
                              {step.endedAt && <span className="field-hint">{formatDuration(stepDuration, t)}</span>}
                              <button
                                type="button"
                                className={`run-log-btn ${isOpen ? 'active' : ''}`}
                                title={t('pipelineRun.viewLog')}
                                aria-label={t('pipelineRun.viewLog')}
                                aria-expanded={isOpen}
                                onClick={(e) => void openStepLogs(run, step, e)}
                              >
                                <IconLog size={14} />
                              </button>
                            </div>
                          </div>
                        );
                      })}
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
          scripts={popoverLogs?.scripts}
          loading={logLoading && !popoverLogs}
          error={logPopover.error}
          onClose={() => setLogPopover(null)}
        />
      )}
    </div>
  );
}

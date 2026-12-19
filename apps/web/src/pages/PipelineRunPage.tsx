import { useEffect, useMemo, useRef, useState, type MouseEvent } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import type { PipelineRunStatus, PipelineScriptRun, PipelineStepRun, PipelineUnitStatus } from '@workbench/shared';
import { usePipelineRun } from '../api/usePipelineRun';
import { useI18n } from '../i18n';
import { IconCaret, IconLog, IconStop } from '../components/Icons';
import { LogPopover, type LogPopoverAnchor } from '../components/LogPopover';
import { OpenWithModal } from '../components/OpenWithModal';

function unitLabel(tr: (k: string) => string, status: PipelineUnitStatus): string {
  switch (status) {
    case 'running':
      return tr('pipelineRun.statusRunning');
    case 'awaitingInput':
      return tr('pipelineRun.statusAwaitingInput');
    case 'succeeded':
      return tr('pipelineRun.statusSucceeded');
    case 'failed':
      return tr('pipelineRun.statusFailed');
    case 'cancelled':
      return tr('pipelineRun.statusCancelled');
    default:
      return tr('pipelineRun.statusPending');
  }
}

function runLabel(tr: (k: string) => string, status: PipelineRunStatus): string {
  switch (status) {
    case 'running':
      return tr('pipelineRun.runRunning');
    case 'succeeded':
      return tr('pipelineRun.runSucceeded');
    case 'failed':
      return tr('pipelineRun.runFailed');
    default:
      return tr('pipelineRun.runCancelled');
  }
}

interface StepLogPopover {
  stepId: string;
  script: PipelineScriptRun;
  title: string;
  error?: string;
  anchor: LogPopoverAnchor;
}

export function PipelineRunPage() {
  const { t: tr } = useI18n();
  const { id, runId } = useParams<{ id: string; runId: string }>();
  const navigate = useNavigate();
  const { run, logs, loading, error, attach, cancel, fetchStepLogs, openWithRequest, provideOpenWith } =
    usePipelineRun();
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [logPopover, setLogPopover] = useState<StepLogPopover | null>(null);
  const [logLoading, setLogLoading] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  /** 用户手动关闭打开方式弹窗后不再自动弹出（服务端仍等待超时） */
  const [dismissedOpenWith, setDismissedOpenWith] = useState<string | null>(null);
  const fetchedRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    if (runId) void attach(runId);
  }, [runId, attach]);

  // 新的挂起请求出现时重置「手动关闭」标记
  useEffect(() => {
    setDismissedOpenWith(null);
  }, [openWithRequest?.scriptId]);

  const toggleStep = (stepId: string) => {
    setLogPopover(null);
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(stepId)) next.delete(stepId);
      else next.add(stepId);
      return next;
    });
  };

  /** 点击日志图标：按需拉取该步骤日志并在悬浮窗展示（不内联常驻） */
  const openScriptLog = async (step: PipelineStepRun, script: PipelineScriptRun, e: MouseEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    const same = logPopover?.stepId === step.stepId && logPopover?.script.scriptId === script.scriptId;
    if (same) {
      setLogPopover(null);
      return;
    }
    const rect = e.currentTarget.getBoundingClientRect();
    const scriptLabel = script.label || script.scriptId;
    setLogPopover({
      stepId: step.stepId,
      script,
      title: `${step.index + 1}. ${step.name || '—'} · ${scriptLabel}`,
      error: script.error || step.error || (run?.status === 'failed' ? run.error : undefined),
      anchor: { top: rect.top, bottom: rect.bottom, right: rect.right },
    });
    if (fetchedRef.current.has(step.stepId)) return;
    fetchedRef.current.add(step.stepId);
    setLogLoading(true);
    try {
      await fetchStepLogs(step.stepId);
    } catch {
      /* 忽略：弹窗内显示暂无日志 */
    } finally {
      setLogLoading(false);
    }
  };

  const doCancel = async () => {
    setCancelling(true);
    try {
      await cancel();
    } catch {
      /* 忽略 */
    } finally {
      setCancelling(false);
    }
  };

  const progress = useMemo(() => {
    if (!run || run.totalSteps === 0) return 0;
    return Math.round((run.currentStepIndex / run.totalSteps) * 100);
  }, [run]);

  if (loading && !run) {
    return (
      <div className="page">
        <div className="empty">
          <div className="empty-title">{tr('pipelineRun.loading')}</div>
        </div>
      </div>
    );
  }

  if (error && !run) {
    return (
      <div className="page">
        <div className="empty">
          <div className="empty-title">{tr('pipelineRun.notFound')}</div>
          <div className="empty-desc">{error}</div>
          <button className="btn secondary" onClick={() => navigate('/pipelines')}>
            {tr('pipelineRun.backToList')}
          </button>
        </div>
      </div>
    );
  }

  if (!run) return null;

  const running = run.status === 'running';
  const missingId = id;
  const popoverKey = logPopover ? `${logPopover.stepId}:${logPopover.script.scriptId}` : '';
  const popoverScripts = logPopover
    ? [
        {
          scriptId: logPopover.script.scriptId,
          label: logPopover.script.label || logPopover.script.scriptId,
          log: logs[popoverKey] ?? '',
        },
      ]
    : undefined;

  return (
    <div className="page">
      <div className="toolbar">
        <button className="btn secondary" onClick={() => navigate('/pipelines')}>
          {tr('pipelineRun.backToList')}
        </button>
        <div className="toolbar-spacer" />
        <button
          className="btn secondary"
          onClick={() => missingId && navigate(`/pipelines/${missingId}/edit`)}
        >
          {tr('pipelines.editAction')}
        </button>
        {running && (
          <button className="btn danger" onClick={() => void doCancel()} disabled={cancelling}>
            <IconStop size={15} /> {cancelling ? tr('pipelineRun.cancelling') : tr('pipelineRun.cancel')}
          </button>
        )}
      </div>

      <section className="run-header">
        <div className="run-title-row">
          <h2 className="run-title">{run.pipelineName}</h2>
          <span className={`badge run-status status-${run.status}`}>{runLabel(tr, run.status)}</span>
          {run.interrupted && <span className="flag flag-risk risk-medium">{tr('pipelineRun.interrupted')}</span>}
        </div>
        <div className="progress-bar">
          <div className="progress-fill" style={{ width: `${progress}%` }} />
        </div>
        <div className="run-meta">
          <span>{tr('pipelineRun.currentStep', { index: Math.min(run.currentStepIndex + 1, run.totalSteps), total: run.totalSteps })}</span>
          <span>{new Date(run.startedAt).toLocaleString()}</span>
        </div>
      </section>

      <div className="run-steps">
        {run.steps.map((step) => {
          const open = expanded.has(step.stepId);
          return (
            <div className={`run-step status-${step.status}`} key={step.stepId}>
              <button className="run-step-head" onClick={() => toggleStep(step.stepId)} aria-expanded={open}>
                <IconCaret size={14} className={`group-chevron ${open ? '' : 'collapsed'}`} />
                <span className="step-index">{step.index + 1}</span>
                <span className="run-step-name">{step.name || '—'}</span>
                <span className={`badge unit-status status-${step.status}`}>{unitLabel(tr, step.status)}</span>
              </button>
              {open && (
                <div className="run-step-body">
                  {step.scripts.map((script) => {
                    const isLogOpen = logPopover?.stepId === step.stepId && logPopover?.script.scriptId === script.scriptId;
                    return (
                      <div className="run-script" key={script.scriptId}>
                        <div className="run-script-head">
                          <span className="script-label">{script.label || script.scriptId}</span>
                          {script.virtual && (
                            <span className="type-chip inline">{tr('pipelineRun.stepAction')}</span>
                          )}
                          <span className={`badge unit-status status-${script.status}`}>{unitLabel(tr, script.status)}</span>
                          {script.exitCode !== undefined && (
                            <span className="field-hint">{tr('pipelineRun.exitCode', { code: script.exitCode })}</span>
                          )}
                          <button
                            type="button"
                            className={`run-log-btn ${isLogOpen ? 'active' : ''}`}
                            title={tr('pipelineRun.viewLog')}
                            aria-label={tr('pipelineRun.viewLog')}
                            aria-expanded={isLogOpen}
                            onClick={(e) => void openScriptLog(step, script, e)}
                          >
                            <IconLog size={14} />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })}
      </div>

      {openWithRequest && dismissedOpenWith !== openWithRequest.scriptId && (
        <OpenWithModal
          options={openWithRequest.options}
          onChoose={(choice) => {
            setDismissedOpenWith(null);
            void provideOpenWith(choice);
          }}
          onClose={() => setDismissedOpenWith(openWithRequest.scriptId)}
        />
      )}

      {logPopover && (
        <LogPopover
          anchor={logPopover.anchor}
          title={logPopover.title}
          scripts={popoverScripts}
          loading={logLoading && logs[popoverKey] === undefined}
          error={logPopover.error}
          onClose={() => setLogPopover(null)}
        />
      )}
    </div>
  );
}

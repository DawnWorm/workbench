import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import type { PipelineRunStatus, PipelineUnitStatus } from '@workbench/shared';
import { usePipelineRun } from '../api/usePipelineRun';
import { useI18n } from '../i18n';
import { IconStop, IconChevronDown } from '../components/Icons';

function unitLabel(tr: (k: string) => string, status: PipelineUnitStatus): string {
  switch (status) {
    case 'running':
      return tr('pipelineRun.statusRunning');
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

export function PipelineRunPage() {
  const { t: tr } = useI18n();
  const { id, runId } = useParams<{ id: string; runId: string }>();
  const navigate = useNavigate();
  const { run, logs, loading, error, attach, cancel, fetchStepLogs } = usePipelineRun();
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [cancelling, setCancelling] = useState(false);
  const fetchedRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    if (runId) void attach(runId);
  }, [runId, attach]);

  const toggleStep = (stepId: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(stepId)) next.delete(stepId);
      else next.add(stepId);
      return next;
    });
    if (!fetchedRef.current.has(stepId)) {
      fetchedRef.current.add(stepId);
      void fetchStepLogs(stepId).catch(() => {});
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
        {run.error && <div className="form-error">{run.error}</div>}
      </section>

      <div className="run-steps">
        {run.steps.map((step) => {
          const open = expanded.has(step.stepId);
          return (
            <div className={`run-step status-${step.status}`} key={step.stepId}>
              <button className="run-step-head" onClick={() => toggleStep(step.stepId)} aria-expanded={open}>
                <IconChevronDown size={16} className={`group-chevron ${open ? '' : 'collapsed'}`} />
                <span className="step-index">{step.index + 1}</span>
                <span className="run-step-name">{step.name || '—'}</span>
                <span className={`badge unit-status status-${step.status}`}>{unitLabel(tr, step.status)}</span>
                {step.error && <span className="form-error inline">{step.error}</span>}
              </button>
              {open && (
                <div className="run-step-body">
                  {step.scripts.map((script) => {
                    const key = `${step.stepId}:${script.scriptId}`;
                    const text = logs[key] ?? '';
                    return (
                      <div className="run-script" key={script.scriptId}>
                        <div className="run-script-head">
                          <span className="script-label">{script.label || script.scriptId}</span>
                          <span className={`badge unit-status status-${script.status}`}>{unitLabel(tr, script.status)}</span>
                          {script.exitCode !== undefined && (
                            <span className="field-hint">{tr('pipelineRun.exitCode', { code: script.exitCode })}</span>
                          )}
                          {script.error && <span className="form-error inline">{script.error}</span>}
                        </div>
                        <pre className="log-view">{text || tr('pipelineRun.noLogs')}</pre>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

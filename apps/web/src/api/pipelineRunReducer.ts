import type { PipelineRun, PipelineRunProgress } from '@workbench/shared';

/**
 * 纯函数：把一条进度增量合并进运行快照（供 usePipelineRun 使用，便于单测）。
 * - 更新运行状态 / 进度；
 * - 若增量携带步骤快照，按 stepId 替换对应步骤；
 * - 终态（status !== 'running'）由调用方据此收尾关闭连接。
 */
export function applyProgressToRun(run: PipelineRun, p: PipelineRunProgress): PipelineRun {
  const next: PipelineRun = {
    ...run,
    status: p.status,
    currentStepIndex: p.currentStepIndex,
    totalSteps: p.totalSteps,
  };
  if (p.step) {
    const step = p.step;
    next.steps = run.steps.map((s) => (s.stepId === step.stepId ? step : s));
  }
  return next;
}

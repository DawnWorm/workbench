import fs from 'node:fs';
import {
  isInlineCodeStep,
  type PipelineStep,
  type ResolvedRuntime,
  type Step,
} from '@workbench/shared';
import { ValidationError } from '../../errors.js';
import { validateParamSchema } from '../../services/param.validator.js';
import { injectParams } from '../../services/param.inject.js';
import { preflightSteps } from '../../services/shell.preflight.js';
import { resolveRuntime, resolveForTool } from '../../services/runtime.resolver.js';
import { resolveHomePath, applyHomeToPipeline } from '../../services/home.variable.js';
import { applyStepVariant, applyPipelineVariants } from '../../engine/step.variant.js';
import { normalizeRuntimeStep } from '../../engine/step.normalize.js';
import { materializeInlineCode } from '../../engine/inline.code.js';
import type { KindDeps, PipelineAction, StepKindHandler } from './registry.js';

/**
 * 内联脚本归一化：与 `normalizeStep` 行为一致，但**保留 variants**（D15）。
 * 工具链路已下线平台变体，流水线内联脚本仍支持导入/接口传入的变体生效。
 */
function normalizeInlineStep(step: Step): Step {
  return normalizeRuntimeStep(step, { preserveVariants: true });
}

/** 清理 Java @argfile 临时目录（best-effort） */
function cleanupArgDir(argDir: string | undefined): void {
  if (!argDir) return;
  try {
    fs.rmSync(argDir, { recursive: true, force: true });
  } catch {
    /* 忽略 */
  }
}

/**
 * `script` 步骤类型 handler。
 *
 * 三种脚本分支：
 * - inline：内联脚本（保留平台变体）
 * - tool + command：引用工具的启动脚本（执行期取最新脚本，保留锁定快照）
 * - tool + 其它：委托 ToolExecutor.execute（保持既有「打开即成功」语义）
 */
export function createScriptKindHandler(): StepKindHandler {
  return {
    kind: 'script',
    labelKey: 'pipeline.kindScript',

    normalize(step: PipelineStep): PipelineStep {
      const scripts = (step.scripts ?? []).map((script) => {
        if (script.source === 'inline') {
          if (!script.step) {
            throw new ValidationError(`sys:stepCommandRequired:${JSON.stringify({ p1: step.name || '' })}`);
          }
          const normalized = normalizeInlineStep(script.step);
          if (!normalized.command?.trim()) {
            throw new ValidationError(`sys:stepCommandRequired:${JSON.stringify({ p1: step.name || '' })}`);
          }
          validateParamSchema(script.params);
          return { ...script, step: normalized };
        }
        // source === 'tool'：仅校验 toolId 非空、label 兜底
        if (!script.toolId?.trim()) {
          throw new ValidationError(
            `sys:pipelineToolMissing:${JSON.stringify({ p1: script.label || script.id })}`,
          );
        }
        return { ...script, toolId: script.toolId.trim(), label: script.label || script.toolId };
      });
      return { ...step, scripts };
    },

    describe(step: PipelineStep) {
      return (step.scripts ?? []).map((script) => ({
        scriptId: script.id,
        label: script.label || script.toolId || script.id,
      }));
    },

    async resolve(step: PipelineStep, deps: KindDeps): Promise<PipelineAction[]> {
      return (step.scripts ?? []).map((script): PipelineAction => {
        let handle: { kill(): void } | undefined;

        const action: PipelineAction = {
          scriptId: script.id,
          label: script.label,
          kill: () => handle?.kill(),
          run: async (ctx) => {
            const settings = deps.settings.get();
            const home = resolveHomePath(settings);
            if (!home) return { ok: false, error: 'sys:homeRequired' };

            // ---- 内联脚本 ----
            if (script.source === 'inline') {
              if (!script.step) return { ok: false, error: 'sys:stepCommandRequired' };
              const stepForRun = applyStepVariant(script.step);
              const blocked = preflightSteps([stepForRun]);
              if (blocked) return { ok: false, error: blocked };

              let runtime: ResolvedRuntime;
              try {
                // 内联脚本锁定个性化运行环境时直接使用快照（不读全局设置）
                if (script.runtimeOverride?.locked && script.runtimeOverride.resolved) {
                  runtime = structuredClone(script.runtimeOverride.resolved);
                } else {
                  runtime = await resolveRuntime({ settings, step: stepForRun, vars: { WB_HOME: home } });
                }
              } catch (err) {
                return { ok: false, error: (err as Error).message };
              }

              const codeStep = isInlineCodeStep(stepForRun);
              const templateStyle = codeStep ? 'mustache' : 'both';
              const injected = injectParams({
                steps: [stepForRun],
                params: script.params,
                values: script.args ?? {},
                firstStepType: stepForRun.type,
                baseEnv: runtime.env,
                runtimeKind: runtime.kind,
                templateStyle,
              });
              const finalStep = applyHomeToPipeline(injected.pipeline, home, templateStyle).steps[0];
              const timeoutMs = (stepForRun.timeout ?? 0) > 0 ? (stepForRun.timeout ?? 0) * 1000 : 0;
              let materialized;
              try {
                materialized = materializeInlineCode(finalStep, runtime, {
                  manifestPath: deps.inlineManifestPath,
                  runId: ctx.runId,
                });
              } catch (err) {
                cleanupArgDir(injected.argDir);
                return { ok: false, error: (err as Error).message };
              }
              try {
                const result = await deps.runner.run({
                  step: materialized?.step ?? finalStep,
                  runtime: materialized?.runtime ?? runtime,
                  cwd: finalStep.cwd,
                  programArgs: injected.programArgs,
                  env: injected.env,
                  timeoutMs,
                  onLog: ctx.onLog,
                  signal: ctx.signal,
                  onSpawn: (h) => {
                    handle = h;
                  },
                });
                return { ok: result.ok, exitCode: result.exitCode, error: result.error };
              } finally {
                materialized?.cleanup();
                cleanupArgDir(injected.argDir);
              }
            }

            // ---- 引用工具 ----
            let tool;
            try {
              tool = deps.tools.get(script.toolId!);
            } catch {
              return {
                ok: false,
                error: `sys:pipelineToolMissing:${JSON.stringify({ p1: script.label })}`,
              };
            }

            // 非 command 类型：委托既有 ToolExecutor（自带闸门）
            if (tool.type !== 'command' || !tool.command) {
              action.selfGated = true;
              const res = await deps.executor.execute(tool);
              const ok = res.ok !== false;
              return { ok, error: ok ? undefined : res.message };
            }

            // command 类型：执行工具启动脚本（等待退出语义，执行期取最新脚本）
            const effective = applyPipelineVariants(tool.command.start);
            const steps = effective.steps ?? [];
            const first = steps[0];
            if (!first) return { ok: false, error: 'sys:stepCommandRequired' };
            const blocked = preflightSteps(steps);
            if (blocked) return { ok: false, error: blocked };

            const vars = {
              WB_TOOL_NAME: tool.name,
              WB_TOOL_CWD: first.cwd ?? process.cwd(),
              WB_HOME: home,
            };
            let runtime0: ResolvedRuntime;
            try {
              runtime0 = await resolveForTool(tool, first, settings, vars);
            } catch (err) {
              return { ok: false, error: (err as Error).message };
            }

            const injected = injectParams({
              steps,
              params: tool.command.params,
              values: script.args ?? {},
              firstStepType: first.type,
              baseEnv: runtime0.env,
              runtimeKind: runtime0.kind,
            });
            const finalPipeline = applyHomeToPipeline(injected.pipeline, home);

            try {
              let exitCode: number | null = 0;
              for (let i = 0; i < finalPipeline.steps.length; i++) {
                const s = finalPipeline.steps[i];
                let rt: ResolvedRuntime;
                if (i === 0) {
                  rt = runtime0;
                } else {
                  try {
                    rt = await resolveRuntime({ settings, step: s, vars });
                  } catch (err) {
                    return { ok: false, error: (err as Error).message };
                  }
                }
                const stepEnv = i === 0 ? injected.env : { ...(rt.env ?? {}) };
                const stepArgs = i === 0 ? injected.programArgs : [];
                const timeoutMs = (s.timeout ?? 0) > 0 ? (s.timeout ?? 0) * 1000 : 0;
                const result = await deps.runner.run({
                  step: s,
                  runtime: rt,
                  cwd: s.cwd,
                  programArgs: stepArgs,
                  env: stepEnv,
                  timeoutMs,
                  onLog: ctx.onLog,
                  signal: ctx.signal,
                  onSpawn: (h) => {
                    handle = h;
                  },
                });
                exitCode = result.exitCode;
                if (!result.ok) {
                  return { ok: false, exitCode: result.exitCode, error: result.error };
                }
              }
              return { ok: true, exitCode };
            } finally {
              cleanupArgDir(injected.argDir);
            }
          },
        };

        return action;
      });
    },
  };
}

import fs from 'node:fs';
import type {
  PipelineScript,
  PipelineStep,
  PreviewResult,
  PreviewScriptResult,
  PreviewStepResult,
} from '@workbench/shared';
import type { PipelineScriptRunner } from '../engine/pipeline.script.runner.js';
import type { SettingsService } from './settings.service.js';
import type { ToolService } from './tool.service.js';
import type { ToolExecutor } from './tool.executor.js';
import type { ToolExecutionGate } from './tool.gate.js';
import type { OpenService } from './open.service.js';
import { resolveHomePath, substituteHome } from './home.variable.js';
import type { KindDeps, PipelineStepKindRegistry } from '../pipeline/kinds/registry.js';

export interface PreviewDeps {
  settings: SettingsService;
  tools: ToolService;
  executor: ToolExecutor;
  runner: PipelineScriptRunner;
  gate: ToolExecutionGate;
  kinds: PipelineStepKindRegistry;
  open: OpenService;
  /** 内联代码临时目录 manifest 路径（可选） */
  inlineManifestPath?: string;
}

/** 单个脚本日志上限（预执行只用于人工查看，避免超大响应） */
const MAX_LOG_CHARS = 200_000;

/**
 * 预执行服务：执行**未保存**的流水线/脚本草稿，复用步骤类型注册表与等待退出执行器。
 *
 * - 不写运行记录、不写日志文件、不推送 WS，仅同步返回结果；
 * - 复用全局执行闸门，避免预执行打满并发；
 * - 非命令类工具（文件/应用/书签）不参与预执行（避免真实打开应用），标记 skipped；
 * - 失败即停止后续脚本与步骤，与正式执行语义一致；
 * - 不做环境隔离：命令在本机真实执行（见沙箱评估结论）。
 */
export class PipelinePreviewService {
  constructor(private readonly deps: PreviewDeps) {}

  async run(steps: PipelineStep[]): Promise<PreviewResult> {
    const results: PreviewStepResult[] = [];
    let allOk = true;

    for (let i = 0; i < steps.length; i++) {
      const step = steps[i];
      const stepResult: PreviewStepResult = {
        stepId: step.id,
        name: step.name || '',
        status: 'succeeded',
        scripts: [],
      };
      results.push(stepResult);

      // 非脚本步骤：不真实打开外部应用/文件夹/链接，仅做轻量配置校验并标记 skipped
      if ((step.kind || 'script') !== 'script') {
        const handler = this.deps.kinds.get(step.kind || 'script');
        const label = handler.describe?.(step)[0]?.label ?? step.name ?? '';
        stepResult.scripts.push({
          scriptId: step.id,
          label,
          status: 'skipped',
          log: '',
          durationMs: 0,
          error: await this.validateNonScriptStep(step),
        });
        continue;
      }

      // 非命令类工具不预执行
      const skipped: PipelineScript[] = [];
      const runnableScripts = (step.scripts ?? []).filter((script) => {
        if (script.source !== 'tool' || !script.toolId) return true;
        try {
          const tool = this.deps.tools.get(script.toolId);
          if (tool.type !== 'command' || !tool.command) {
            skipped.push(script);
            return false;
          }
        } catch {
          /* 工具缺失交给 resolve 报错 */
        }
        return true;
      });

      for (const script of skipped) {
        stepResult.scripts.push({
          scriptId: script.id,
          label: script.label,
          status: 'skipped',
          log: '',
          durationMs: 0,
          error: 'sys:previewNotRunnable',
        });
      }

      if (runnableScripts.length === 0) {
        continue;
      }

      const handler = this.deps.kinds.get(step.kind);
      let actions;
      try {
        const normalized = handler.normalize({ ...step, scripts: runnableScripts });
        actions = await handler.resolve(normalized, this.kindDeps());
      } catch (err) {
        stepResult.status = 'failed';
        stepResult.scripts.push({
          scriptId: step.id,
          label: step.name || '',
          status: 'failed',
          log: '',
          durationMs: 0,
          error: (err as Error).message,
        });
        allOk = false;
        break;
      }

      for (let idx = 0; idx < actions.length; idx++) {
        const action = actions[idx];
        const started = Date.now();
        let log = '';
        let ok = false;
        let exitCode: number | null | undefined;
        let error: string | undefined;

        const gated = !action.selfGated;
        if (gated) await this.deps.gate.acquire();
        try {
          const res = await action.run({
            runId: 'preview',
            stepIndex: i,
            scriptIndex: idx,
            logPath: '',
            onLog: (chunk) => {
              if (log.length < MAX_LOG_CHARS) log += chunk;
            },
            signal: { cancelled: false },
          });
          ok = res.ok;
          exitCode = res.exitCode;
          error = res.error;
        } catch (err) {
          error = (err as Error).message;
        } finally {
          if (gated) this.deps.gate.release();
        }

        stepResult.scripts.push({
          scriptId: action.scriptId,
          label: action.label,
          status: ok ? 'succeeded' : 'failed',
          exitCode,
          error,
          log,
          durationMs: Date.now() - started,
        });

        if (!ok) {
          stepResult.status = 'failed';
          allOk = false;
          break;
        }
      }

      if (!allOk) break;
    }

    return { ok: allOk, steps: results };
  }

  /**
   * 非脚本步骤的轻量校验（不产生副作用）：
   * 返回 `sys:` 协议串作为 skipped 结果的摘要，交给前端翻译。
   */
  private async validateNonScriptStep(step: PipelineStep): Promise<string> {
    const cfg = (step.config ?? {}) as Record<string, unknown>;
    const home = resolveHomePath(this.deps.settings.get());

    if (step.kind === 'open') {
      const raw = typeof cfg.path === 'string' ? cfg.path.trim() : '';
      if (!raw) return 'sys:previewPathMissing';
      const path = home ? substituteHome(raw, home) : raw;
      if (!fs.existsSync(path)) {
        return `sys:previewPathMissing:${JSON.stringify({ p1: path })}`;
      }
      if (cfg.target === 'file') {
        const openWith = typeof cfg.openWith === 'string' ? cfg.openWith.trim() : '';
        if (openWith) return 'sys:previewOpenWithConfigured';
        // 只读候选缓存：未命中不做同步枚举，避免预览触发 PowerShell 扫描
        const options = this.deps.open.peekOpenWithOptions(path);
        if (options === undefined) return 'sys:previewPathOk';
        return options.length > 0
          ? `sys:previewOpenWithAvailable:${JSON.stringify({ p1: String(options.length) })}`
          : 'sys:previewNoOpenWith';
      }
      return 'sys:previewPathOk';
    }

    if (step.kind === 'app') {
      const appId = typeof cfg.appId === 'string' ? cfg.appId.trim() : '';
      if (!appId) return 'sys:previewAppMissing';
      try {
        const apps = await this.deps.open.listInstalledApps();
        const name = typeof cfg.displayName === 'string' ? cfg.displayName : '';
        const hit = apps.some((a) => a.appId === appId || (name && a.name === name));
        return hit
          ? 'sys:previewAppOk'
          : `sys:previewAppMissing:${JSON.stringify({ p1: name || appId })}`;
      } catch {
        // 应用列表不可用时不做否定判断
        return 'sys:previewAppOk';
      }
    }

    if (step.kind === 'bookmark') {
      const url = typeof cfg.url === 'string' ? cfg.url.trim() : '';
      return /^https?:\/\/\S+$/i.test(url)
        ? 'sys:previewUrlOk'
        : `sys:previewUrlInvalid:${JSON.stringify({ p1: url })}`;
    }

    return 'sys:previewNotRunnable';
  }

  private kindDeps(): KindDeps {
    const { settings, tools, executor, runner, open, inlineManifestPath } = this.deps;
    return { settings, tools, executor, runner, open, inlineManifestPath };
  }
}

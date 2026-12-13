import { execFile } from 'node:child_process';
import net from 'node:net';
import { promisify } from 'node:util';
import { EventEmitter } from 'node:events';
import type { Module, ModuleStatus, RuntimeStatus, HealthCheck } from '@workbeach/shared';
import type { PlatformAdapter } from '../platform/adapter.js';
import { PipelineRunner } from './pipeline.runner.js';

const execFileP = promisify(execFile);

/** 单次健康检查结果 */
export interface CheckResult {
  target: string;
  healthy: boolean;
  lastChecked: number;
}

/**
 * 进程编排器：管理模块的启动/停止生命周期 + 健康检查轮询。
 * 状态变化通过 EventEmitter 通知，供 WebSocket 推送。
 */
export class ProcessManager extends EventEmitter {
  private readonly statuses = new Map<string, ModuleStatus>();
  private readonly timers = new Map<string, NodeJS.Timeout>();
  private readonly runner: PipelineRunner;

  constructor(
    private readonly adapter: PlatformAdapter,
    logDir?: string,
    private readonly settings?: { get: () => import('@workbeach/shared').Settings },
  ) {
    super();
    this.runner = new PipelineRunner(adapter, logDir);
  }

  getStatus(moduleId: string): ModuleStatus {
    return (
      this.statuses.get(moduleId) ?? {
        moduleId,
        status: 'stopped',
        checks: [],
      }
    );
  }

  async start(mod: Module): Promise<ModuleStatus> {
    if (this.statuses.get(mod.id)?.status === 'running') {
      return this.statuses.get(mod.id)!;
    }
    // 前台展示的文案一律发 `sys:` 前缀 key，由前端 i18n 翻译（禁止后端硬编码中文）
    this.setStatus(mod.id, 'starting', { currentStep: 'sys:starting' });

    try {
      const results = await this.runner.run(mod.start, {
        // 模块的每个步骤按自己的 runtime 配置解析（Java / JS / Python）
        settings: this.settings?.get(),
        vars: { WB_MODULE_NAME: mod.name },
        observer: {
          // step.name 来自用户模块配置，属于用户数据，原样透传
          onStepStart: (step) => this.setStatus(mod.id, 'starting', { currentStep: step.name }),
        },
      });
      const failed = results.find((r) => !r.ok);
      if (failed) {
        this.setStatus(mod.id, 'error', { error: failed.error ?? 'sys:startFailed' });
        return this.statuses.get(mod.id)!;
      }

      // 有健康检查：保持 starting，由轮询判定真正就绪后再置 running
      if (mod.healthChecks.length > 0) {
        this.setStatus(mod.id, 'starting', { currentStep: 'sys:waitingReady' });
        this.startMonitoring(mod);
      } else {
        // 无健康检查：脚本成功拉起即视为 running（调用方自行决定是否等待）
        this.setStatus(mod.id, 'running');
      }
    } catch (err) {
      this.setStatus(mod.id, 'error', { error: (err as Error).message });
    }
    return this.statuses.get(mod.id)!;
  }

  async stop(mod: Module): Promise<ModuleStatus> {
    this.setStatus(mod.id, 'stopping');
    this.stopMonitoring(mod.id);
    try {
      await this.runner.run(mod.stop, {
        settings: this.settings?.get(),
        vars: { WB_MODULE_NAME: mod.name },
      });
    } catch (err) {
      // 停止失败不阻断状态置为 stopped
    }
    this.setStatus(mod.id, 'stopped');
    return this.statuses.get(mod.id)!;
  }

  /** 开始后台健康监测 */
  startMonitoring(mod: Module): void {
    this.stopMonitoring(mod.id);
    const tick = async () => {
      const checks = await this.runChecks(mod.healthChecks);
      const prev = this.statuses.get(mod.id);
      const allHealthy = checks.length > 0 && checks.every((c) => c.healthy);
      const nextStatus: RuntimeStatus = allHealthy ? 'running' : prev?.status === 'running' ? 'error' : 'starting';
      const status: ModuleStatus = {
        moduleId: mod.id,
        status: nextStatus,
        checks,
        currentStep: prev?.currentStep,
        error: prev?.error,
      };
      this.statuses.set(mod.id, status);
      this.emit('status', status);
    };
    void tick();
    const timer = setInterval(tick, this.pickInterval(mod.healthChecks));
    this.timers.set(mod.id, timer);
  }

  stopMonitoring(moduleId: string): void {
    const timer = this.timers.get(moduleId);
    if (timer) {
      clearInterval(timer);
      this.timers.delete(moduleId);
    }
  }

  /** 启动时主动探测一次所有已配置检查的模块 */
  async probeAll(modules: Module[]): Promise<void> {
    for (const mod of modules) {
      if (mod.healthChecks.length === 0) continue;
      this.startMonitoring(mod);
    }
  }

  private async runChecks(checks: HealthCheck[]): Promise<CheckResult[]> {
    return Promise.all(
      checks.map(async (c) => {
        const healthy = await this.checkOne(c);
        return { target: c.target, healthy, lastChecked: Date.now() };
      }),
    );
  }

  private async checkOne(c: HealthCheck): Promise<boolean> {
    try {
      if (c.type === 'url') {
        const res = await fetch(c.target, { signal: AbortSignal.timeout(c.timeout * 1000) });
        return res.ok;
      }
      if (c.type === 'port') {
        const [host, portStr] = c.target.split(':');
        const port = Number(portStr);
        // 用纯 Node TCP 连接探测，跨平台且不依赖 nc
        return await new Promise<boolean>((resolve) => {
          const socket = new net.Socket();
          const done = (ok: boolean) => {
            socket.destroy();
            resolve(ok);
          };
          socket.setTimeout(c.timeout * 1000);
          socket.once('connect', () => done(true));
          socket.once('timeout', () => done(false));
          socket.once('error', () => done(false));
          socket.connect(port, host || '127.0.0.1');
        });
      }
      // script
      await execFileP(c.target, { timeout: c.timeout * 1000, shell: true });
      return true;
    } catch {
      return false;
    }
  }

  private pickInterval(checks: HealthCheck[]): number {
    return Math.max(2000, Math.min(...checks.map((c) => c.interval * 1000), 30000));
  }

  private setStatus(moduleId: string, status: RuntimeStatus, extra?: Partial<ModuleStatus>): void {
    const prev = this.statuses.get(moduleId);
    const next: ModuleStatus = {
      moduleId,
      status,
      checks: prev?.checks ?? [],
      ...extra,
    };
    this.statuses.set(moduleId, next);
    this.emit('status', next);
  }
}

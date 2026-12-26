import { execFile, exec } from 'node:child_process';
import net from 'node:net';
import path from 'node:path';
import { existsSync, readdirSync } from 'node:fs';
import { access } from 'node:fs/promises';
import { promisify } from 'node:util';
import { EventEmitter } from 'node:events';
import { IDLE_PROBE_INTERVAL_MS, type Module, type ModuleStatus, type RuntimeStatus, type HealthCheck } from '@workbench/shared';
import type { PlatformAdapter } from '../platform/adapter.js';
import { PipelineRunner } from './pipeline.runner.js';
import { which } from '../services/runtime.detector.js';
import { preflightSteps } from '../services/shell.preflight.js';
import { resolveHomePath, applyHomeToPipeline, substituteHome } from '../services/home.variable.js';

const execFileP = promisify(execFile);
const execP = promisify(exec);

let bashCache: string | null | undefined;

/** 探测 Git Bash：命中即返回真实路径，避免误用 WSL 的 bash 存根 */
async function findBash(): Promise<string | null> {
  if (process.platform !== 'win32') return 'bash';
  if (bashCache !== undefined) return bashCache;
  const exists = async (p: string) => {
    try { await access(p); return true; } catch { return false; }
  };

  // 1) PATH 上的 bash 中挑 Git Bash（跳过 WSL 存根所在的 WindowsApps/System32）
  try {
    const { stdout } = await execP('where bash');
    const line = stdout.split(/\r?\n/).map((s) => s.trim()).filter(Boolean)
      .find((l) => /git/i.test(l) && !/WindowsApps|System32/i.test(l));
    if (line) { bashCache = line; return bashCache; }
  } catch { /* ignore */ }

  // 2) Git for Windows 注册表 InstallPath
  try {
    const { stdout } = await execP('reg query HKLM\\SOFTWARE\\GitForWindows /v InstallPath');
    const m = stdout.match(/InstallPath\s+REG_SZ\s+(.+)/i);
    const p = m ? path.join(m[1].trim(), 'bin', 'bash.exe') : '';
    if (p && await exists(p)) { bashCache = p; return bashCache; }
  } catch { /* ignore */ }

  // 3) 常见安装位置
  for (const p of ['C:\\Program Files\\Git\\bin\\bash.exe', 'C:\\Program Files (x86)\\Git\\bin\\bash.exe']) {
    if (existsSync(p)) { bashCache = p; return bashCache; }
  }

  // 4) where git 的兄弟目录（Git for Windows 布局：cmd\git.exe → ..\bin\bash.exe）
  try {
    const { stdout } = await execP('where git');
    for (const g of stdout.split(/\r?\n/).map((s) => s.trim()).filter(Boolean)) {
      const cand = path.join(path.dirname(g), '..', 'bin', 'bash.exe');
      if (await exists(cand)) { bashCache = cand; return bashCache; }
    }
  } catch { /* ignore */ }

  // 5) WorkBuddy 内置便携 Git（node 运行时同级目录与安装目录 vendor）
  const candidates: string[] = [];
  const binariesDir = path.resolve(path.dirname(process.execPath), '..', '..');
  candidates.push(path.join(binariesDir, 'PortableGit', 'bin', 'bash.exe'));
  candidates.push(path.join(binariesDir, 'PortableGit', 'usr', 'bin', 'bash.exe'));
  const scanDirs = [
    path.join(binariesDir, 'PortableGit', 'versions'),
    path.join(process.env.LOCALAPPDATA ?? '', 'Programs', 'WorkBuddy', 'versions'),
  ];
  for (const dir of scanDirs) {
    try {
      for (const v of readdirSync(dir)) {
        candidates.push(path.join(dir, v, 'bin', 'bash.exe'));
        candidates.push(path.join(dir, v, 'usr', 'bin', 'bash.exe'));
        candidates.push(path.join(dir, v, 'resources', 'vendor', 'PortableGit', 'usr', 'bin', 'bash.exe'));
      }
    } catch { /* 目录不存在则跳过 */ }
  }
  for (const c of candidates) {
    if (await exists(c)) { bashCache = c; return bashCache; }
  }

  bashCache = null;
  return null;
}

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
    private readonly settings?: { get: () => import('@workbench/shared').Settings },
    inlineManifestPath?: string,
  ) {
    super();
    this.runner = new PipelineRunner(adapter, logDir, inlineManifestPath);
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
    // Home 必填：模块启动脚本同样受约束（校验读当前设置，与工具一致）
    const settings = this.settings?.get();
    const home = resolveHomePath(settings);
    if (!home) {
      this.setStatus(mod.id, 'error', { error: 'sys:homeRequired' });
      return this.statuses.get(mod.id)!;
    }

    // 前台展示的文案一律发 `sys:` 前缀 key，由前端 i18n 翻译（禁止后端硬编码中文）
    this.setStatus(mod.id, 'starting', { currentStep: 'sys:starting' });

    try {
      const pipeline = applyHomeToPipeline(mod.start, home);
      // 全量预检：runner 内已跳过逐步预检（skipPreflight），这里统一做一次
      const blocked = preflightSteps(pipeline.steps ?? []);
      if (blocked) {
        this.setStatus(mod.id, 'error', { error: blocked });
        return this.statuses.get(mod.id)!;
      }
      const results = await this.runner.run(pipeline, {
        // 模块的每个步骤按自己的 runtime 配置解析（Java / JS / Python）
        settings,
        vars: { WB_MODULE_NAME: mod.name, WB_HOME: home },
        skipPreflight: true,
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
      const settings = this.settings?.get();
      const home = resolveHomePath(settings);
      const pipeline = home ? applyHomeToPipeline(mod.stop, home) : mod.stop;
      // 与 start 同构：停止脚本也先做一次全量预检
      const blocked = preflightSteps(pipeline.steps ?? []);
      if (blocked) {
        console.warn(`[process] 模块 ${mod.name} 停止脚本预检失败：${blocked}`);
      } else {
        await this.runner.run(pipeline, {
          settings,
          vars: { WB_MODULE_NAME: mod.name, ...(home ? { WB_HOME: home } : {}) },
          skipPreflight: true,
        });
      }
    } catch (err) {
      // 停止失败不阻断状态置为 stopped
    }
    this.setStatus(mod.id, 'stopped');
    // 停止后仍保持空闲健康探测：服务也可能由笔记/工具/外部脚本再次拉起，
    // 若这里永久停掉监测，外部启动后模块状态将一直停留在 stopped。
    if (mod.healthChecks.length > 0) this.startMonitoring(mod, true);
    return this.statuses.get(mod.id)!;
  }

  /**
   * 开始后台健康监测
   * @param idle 空闲探测（非用户主动启动）：放长间隔，降低无谓轮询
   */
  startMonitoring(mod: Module, idle = false): void {
    this.stopMonitoring(mod.id);
    // 状态稳定化：偶发的单轮检查失败（网络抖动/慢响应）不应反复翻转状态。
    // 规则：从未就绪 → 保持启动中；已就绪后连续 2 轮失败 → 判异常；
    //      偶发单轮失败 → 维持运行状态；检查未结束时跳过本轮，避免慢检查堆积。
    let failStreak = 0;
    let everHealthy = false;
    let busy = false;
    const home = resolveHomePath(this.settings?.get());
    const tick = async () => {
      if (busy) return;
      busy = true;
      try {
        const checks = await this.runChecks(mod.healthChecks, home, mod.name);
        const prev = this.statuses.get(mod.id);
        const allHealthy = checks.length > 0 && checks.every((c) => c.healthy);
        if (allHealthy) {
          failStreak = 0;
          everHealthy = true;
        } else {
          failStreak += 1;
        }
        let nextStatus: RuntimeStatus;
        if (allHealthy) {
          nextStatus = 'running';
        } else if (idle && !everHealthy) {
          // 空闲探测（未由用户启动）检查不通过：就是"未启动"，不能显示为"启动中"
          nextStatus = 'stopped';
        } else if (!everHealthy || prev?.status === 'starting') {
          nextStatus = 'starting';
        } else if (failStreak >= 2) {
          nextStatus = 'error';
        } else {
          nextStatus = 'running';
        }
        const status: ModuleStatus = {
          moduleId: mod.id,
          status: nextStatus,
          checks,
          currentStep: prev?.currentStep,
          error: prev?.error,
        };
        this.statuses.set(mod.id, status);
        this.emit('status', status);
      } finally {
        busy = false;
      }
    };
    void tick();
    // 空闲探测用长间隔，用户主动启动后用检查项配置的间隔
    const interval = idle ? IDLE_PROBE_INTERVAL_MS : this.pickInterval(mod.healthChecks);
    const timer = setInterval(tick, interval);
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
      this.startMonitoring(mod, true);
    }
  }

  private async runChecks(checks: HealthCheck[], home?: string, moduleName?: string): Promise<CheckResult[]> {
    return Promise.all(
      checks.map(async (c) => {
        const healthy = await this.checkOne(c, home, moduleName);
        return { target: c.target, healthy, lastChecked: Date.now() };
      }),
    );
  }

  private async checkOne(c: HealthCheck, home?: string, moduleName?: string): Promise<boolean> {
    try {
      // 健康检查与启动/停止脚本一样支持 ${WB_HOME} / {{WB_HOME}}，便于新模块复用变量化路径
      const raw = c.target.trim();
      const target = home ? substituteHome(raw, home) : raw;
      if (c.type === 'url') {
        const res = await fetch(target, { signal: AbortSignal.timeout(c.timeout * 1000) });
        return res.ok;
      }
      if (c.type === 'port') {
        const [host, portStr] = target.split(':');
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
      // script：支持本地脚本文件与内联命令，退出码 0 = 健康
      // 按扩展名选解释器，与启动/停止流水线的 script-file 行为一致：
      //   .ps1 → powershell -File；.sh → bash；其余（.bat/.cmd/.exe/内联命令）→ shell
      const lower = target.toLowerCase();
      const env = home
        ? { ...process.env, WB_HOME: home, ...(moduleName ? { WB_MODULE_NAME: moduleName } : {}) }
        : process.env;
      if (lower.endsWith('.ps1')) {
        const ps = which('pwsh') ?? 'powershell';
        await execFileP(ps, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', target], {
          timeout: c.timeout * 1000,
          env,
        });
        return true;
      }
      if (lower.endsWith('.sh')) {
        // Windows 下 PATH 上的 bash 往往是 WSL 存根（不认 C:/ 路径，报 127），
        // 必须显式解析 Git Bash；解析不到则视为不健康
        const bash = await findBash();
        if (!bash) return false;
        await execFileP(bash, [target], { timeout: c.timeout * 1000, env });
        return true;
      }
      await execFileP(target, { timeout: c.timeout * 1000, shell: true, env });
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

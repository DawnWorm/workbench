import os from 'node:os';
import path from 'node:path';
import type {
  AgentAvailability,
  AgentCapabilities,
  AgentChatEvent,
  AgentId,
  AgentModelList,
  AgentSlashCommand,
  AgentTurnRequest,
} from '@workbench/shared';
import { resolveBinary, runProbeCommand } from './exec.resolver.js';
import type {
  AgentPermissionDefinition,
  AgentProvider,
  DetectContext,
  OptionsContext,
  ParseContext,
  PlatformName,
  ResolvedAgent,
  SpawnSpec,
  TerminalSpawnSpec,
} from '../types.js';

/**
 * 智能体适配器基类：把「定位可执行 / 版本探测 / 默认参数 / 默认模型清单」收敛于此。
 * 子类只关心自己的差异（bin 名、权限参数、事件协议、模型来源）。
 */
export abstract class AbstractAgentProvider implements AgentProvider {
  abstract readonly id: AgentId;
  abstract readonly displayName: string;
  abstract readonly vendor: string;
  abstract readonly description: string;
  abstract readonly binCandidates: string[];
  abstract readonly capabilities: AgentCapabilities;

  /** 探测版本用的**固定参数**（白名单，不允许动态拼接） */
  protected readonly versionArgs: string[] = ['--version'];

  /** 权限选项；默认「跟随 CLI 默认」，子类覆盖 */
  readonly permissions: AgentPermissionDefinition[] = [];

  /**
   * 斜杠命令：默认给出工作台在无头模式下等价可执行的通用动作；
   * 子类按各自 CLI 的官方命令表覆盖（包含仅交互终端可用的命令，kind=cli-only）。
   */
  readonly slashCommands: AgentSlashCommand[] = [
    { id: 'models', kind: 'action', action: 'model', description: '选择本次使用的模型' },
    { id: 'permission', kind: 'action', action: 'permission', description: '选择本次的权限模式' },
    { id: 'folder', kind: 'action', action: 'folder', description: '选择本次的工作目录' },
    { id: 'agent', kind: 'action', action: 'agent', description: '切换到其他智能体' },
    { id: 'new', kind: 'action', action: 'new', description: '开始一个新会话' },
    { id: 'resume', kind: 'action', action: 'history', description: '打开历史会话' },
    { id: 'skills', kind: 'action', action: 'skill', description: '调用已同步到当前智能体的技能' },
    { id: 'copy', kind: 'action', action: 'copy', description: '复制最近一条回答' },
    { id: 'stop', kind: 'action', action: 'stop', description: '停止当前运行' },
  ];

  /** 平台相关的额外搜索目录 */
  extraSearchDirs(platform: PlatformName = this.platformHint()): string[] {
    const home = os.homedir();
    if (platform === 'win') {
      const localAppData = process.env.LOCALAPPDATA ?? path.join(home, 'AppData', 'Local');
      const appData = process.env.APPDATA ?? path.join(home, 'AppData', 'Roaming');
      return [
        path.join(appData, 'npm'),
        path.join(localAppData, 'Programs'),
        path.join(localAppData, 'Microsoft', 'WindowsApps'),
        'C:\\Program Files\\nodejs',
      ];
    }
    return [
      '/opt/homebrew/bin',
      '/opt/homebrew/sbin',
      '/usr/local/bin',
      '/usr/bin',
      path.join(home, '.local', 'bin'),
      path.join(home, '.npm-global', 'bin'),
      // nvm / 当前 node 的 bin 目录（claude、codex 等常装在这里）
      path.dirname(process.execPath),
    ];
  }

  /** 子类可覆盖：从 --version 输出提取版本号 */
  parseVersion(stdout: string): string {
    const line = stdout.split(/\r?\n/).map((s) => s.trim()).find(Boolean) ?? '';
    return line;
  }

  /** 默认探测流程：定位可执行 → 版本探测（只用白名单命令） */
  async detect(ctx: DetectContext): Promise<AgentAvailability> {
    const base = {
      id: this.id,
      displayName: this.displayName,
      vendor: this.vendor,
      description: this.description,
      capabilities: this.capabilities,
    };

    const bin = await resolveBinary(
      this.binCandidates,
      this.extraSearchDirs(ctx.platform),
      ctx.platform,
      ctx.env,
    );
    if (!bin) {
      return {
        ...base,
        available: false,
        reasonCode: 'not_installed',
        reason: '未安装（已搜索 PATH 与常见安装目录）',
      };
    }

    const probe = await runProbeCommand(bin, this.versionArgs, {
      platform: ctx.platform,
      env: ctx.env,
    });
    if (!probe.ok) {
      return {
        ...base,
        available: false,
        path: bin,
        reasonCode: 'probe_failed',
        reason: `已找到可执行但版本探测失败：${probe.error ?? '未知错误'}`,
      };
    }

    return {
      ...base,
      available: true,
      path: bin,
      version: this.parseVersion(probe.stdout || probe.stderr),
    };
  }

  /** 默认模型清单：不提供列表，但允许手输模型名 */
  async listModels(_ctx: OptionsContext): Promise<AgentModelList> {
    return {
      source: 'none',
      items: [{ id: '', label: '跟随 CLI 默认', isDefault: true }],
      allowCustom: true,
      fetchedAt: Date.now(),
      note: '该 CLI 未提供模型列表，可手动输入模型名',
    };
  }

  /** 按权限 id 找参数；找不到就当作「跟随默认」 */
  protected permissionArgs(permissionId?: string): { args: string[]; env?: Record<string, string> } {
    if (!permissionId) return { args: [] };
    const found = this.permissions.find((p) => p.id === permissionId);
    return found ? { args: [...found.args], env: found.env } : { args: [] };
  }

  /** 默认终端模式：直接把交互式 CLI 拉起来 */
  buildTerminalSpawn(req: AgentTurnRequest, env: ResolvedAgent): TerminalSpawnSpec {
    const args: string[] = [];
    if (req.model) args.push(...this.terminalModelArgs(req.model));
    if (req.permissionMode) args.push(...this.permissionArgs(req.permissionMode).args);
    if (req.prompt) args.push(req.prompt);
    return { cmd: env.bin, args, cwd: req.cwd };
  }

  /** 终端模式下的模型参数（默认通用 -m） */
  protected terminalModelArgs(model: string): string[] {
    return ['-m', model];
  }

  abstract buildChatSpawn(req: AgentTurnRequest, env: ResolvedAgent): SpawnSpec;
  abstract parseLine(line: string, ctx: ParseContext): AgentChatEvent[];

  private platformHint(): PlatformName {
    if (process.platform === 'darwin') return 'mac';
    if (process.platform === 'win32') return 'win';
    return 'linux';
  }
}

import type {
  AgentAvailability,
  AgentCapabilities,
  AgentChatEvent,
  AgentId,
  AgentModelList,
  AgentPerAgentSettings,
  AgentPermissionOption,
  AgentSlashCommand,
  AgentTurnRequest,
} from '@workbench/shared';

export type PlatformName = 'mac' | 'win' | 'linux';

/** 一次进程拉起的规格：业务层只认这个，不拼字符串 */
export interface SpawnSpec {
  cmd: string;
  args: string[];
  cwd?: string;
  env?: Record<string, string>;
  /** 提示词走 stdin（超长提示词时使用）；与 args 里的 prompt 二选一 */
  stdin?: string;
}

/** 终端模式的拉起规格（node-pty 用） */
export interface TerminalSpawnSpec {
  cmd: string;
  args: string[];
  cwd?: string;
  env?: Record<string, string>;
}

export interface DetectContext {
  platform: PlatformName;
  env: NodeJS.ProcessEnv;
}

export interface OptionsContext {
  /** 已解析到的可执行绝对路径 */
  bin: string;
  platform: PlatformName;
  /** 可用于读项目级配置的工作目录 */
  cwd?: string;
}

/** 解析后的运行环境（bin + 版本 + 平台 + 该智能体的设置） */
export interface ResolvedAgent {
  bin: string;
  version?: string;
  platform: PlatformName;
  settings: AgentPerAgentSettings;
}

export interface ParseContext {
  agentId: AgentId;
  /** 本次会话内自增，用于给工具/命令事件补 id */
  seq: number;
  /**
   * 会话级流式状态（provider 解析 delta 时累积，assistant 消息到达时收口去重）。
   * 由 ChatSession 按会话创建，provider 不跨会话持有可变状态。
   */
  stream: StreamState;
}

/** 流式增量累积状态（每会话一份） */
export interface StreamState {
  text: string;
  thinking: string;
  sawTextDelta: boolean;
  sawThinkingDelta: boolean;
  /**
   * codex/trae 协议下 item.updated 带的是「累积文本」而非增量，
   * 按 item id 记录已发出的长度，差量后才作为 delta 下发，避免整段重复。
   */
  itemTexts: Map<string, string>;
}

export function createStreamState(): StreamState {
  return {
    text: '',
    thinking: '',
    sawTextDelta: false,
    sawThinkingDelta: false,
    itemTexts: new Map(),
  };
}

/** 权限选项：带风险等级与它对应的命令行参数 */
export interface AgentPermissionDefinition extends AgentPermissionOption {
  /** 该权限档位对应的命令行参数（provider 自己拼，核心层不关心） */
  args: string[];
  /** 可选：额外的环境变量 */
  env?: Record<string, string>;
}

/**
 * 智能体抽象接口。
 * 核心层（会话、路由、落盘、UI）只依赖此接口与统一事件，不含任何具体智能体分支。
 */
export interface AgentProvider {
  readonly id: AgentId;
  readonly displayName: string;
  readonly vendor: string;
  readonly description: string;
  /** 可执行候选名，按优先级 */
  readonly binCandidates: string[];
  readonly capabilities: AgentCapabilities;
  /** 权限选项（含参数映射） */
  readonly permissions: AgentPermissionDefinition[];
  /** 该 CLI 支持的斜杠命令（工作台可执行 / 仅交互终端） */
  readonly slashCommands: AgentSlashCommand[];

  /** 平台相关的额外搜索目录（PATH 缺失兜底） */
  extraSearchDirs(platform: PlatformName): string[];

  /** 探测：定位可执行 + 版本（只允许白名单命令） */
  detect(ctx: DetectContext): Promise<AgentAvailability>;

  /** 模型清单 */
  listModels(ctx: OptionsContext): Promise<AgentModelList>;

  /** 聊天模式：一次无头调用的 spawn 规格 */
  buildChatSpawn(req: AgentTurnRequest, env: ResolvedAgent): SpawnSpec;

  /** 聊天模式：把一行原始输出归一化为 0..N 个统一事件 */
  parseLine(line: string, ctx: ParseContext): AgentChatEvent[];

  /** 终端模式：交互式 TUI 的 spawn 规格 */
  buildTerminalSpawn(req: AgentTurnRequest, env: ResolvedAgent): TerminalSpawnSpec;

  /** 从 --version 输出里提取版本号 */
  parseVersion(stdout: string): string;
}

/** provider 解析行时的宽松 JSON 类型 */
export type Json = Record<string, unknown>;

export function asJson(line: string): Json | undefined {
  const trimmed = line.trim();
  if (!trimmed.startsWith('{')) return undefined;
  try {
    const parsed = JSON.parse(trimmed);
    return parsed && typeof parsed === 'object' ? (parsed as Json) : undefined;
  } catch {
    return undefined;
  }
}

/** 安全取字符串 */
export function str(v: unknown): string | undefined {
  return typeof v === 'string' ? v : undefined;
}

/** 安全取数字（避免把 undefined/NaN 变成 0） */
export function num(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
}

/** 安全取数组 */
export function arr(v: unknown): unknown[] | undefined {
  return Array.isArray(v) ? v : undefined;
}

/** 安全取对象 */
export function obj(v: unknown): Json | undefined {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : undefined;
}

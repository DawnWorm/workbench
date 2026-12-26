// 前后端共享的领域模型类型定义

// 可执行笔记：执行域类型与解析器（前后端唯一实现）
export * from './note-exec';

// 增强 Markdown 嵌入围栏解析与扫描（前后端唯一实现）
export * from './note-embed';

// 笔记内派生（fork）辅助：快照转换、secret 脱敏、快照回构实体（前后端共用）
export * from './note-fork';

// 最小 store ZIP 读写器（前后端唯一实现）
export * from './zip';

// 查找功能：统一检索类型与纯函数契约（前后端唯一实现）
export * from './search';

// RAG 检索：分块、降级与状态契约（前后端唯一实现）
export * from './rag';

import type { ExecLanguage } from './note-exec';
import type { IndexStatus, SearchSettings } from './search';

/** 步骤来源类型 */
export type StepType = 'script-file' | 'inline';

/** 脚本解释器 */
export type ShellType = 'bash' | 'zsh' | 'sh' | 'cmd' | 'powershell';

/** 运行时语言种类；shell 为缺省值，保持旧数据兼容 */
export type RuntimeKind = 'shell' | 'python' | 'node' | 'java';

/** Java 入口形态 */
export type JavaEntryKind = 'source' | 'jar' | 'class' | 'module';

/** 内置步骤类型（PipelineStep.kind 仍保持 string，以兼容扩展） */
export type BuiltinStepKind = 'script' | 'open' | 'app' | 'bookmark';

/** open 步骤目标：文件夹走系统文件管理器，文件才启用「打开方式」能力 */
export type OpenTarget = 'folder' | 'file';

/** open 步骤配置 */
export interface OpenStepConfig {
  target: OpenTarget;
  /** 目标路径（文件或文件夹），支持 {{WB_HOME}} / ${WB_HOME} */
  path: string;
  /** 自定义打开方式（仅 target='file' 有效；缺省走系统默认） */
  openWith?: string;
  /** 打开方式候选（配置期探测后落库，供执行期直接使用） */
  openWithOptions?: { label: string; command: string }[];
  /** 打开策略（仅 target='file' 有效）：ask=无默认时挂起询问（默认）；fail=直接失败 */
  openPolicy?: 'ask' | 'fail';
}

/** app 步骤配置 */
export interface AppStepConfig {
  /** 应用标识：mac=bundleId 或 .app 路径，win=exe 路径，linux=.desktop 名 */
  appId: string;
  /** 展示名快照（可选） */
  displayName?: string;
}

/** bookmark 步骤配置 */
export interface BookmarkStepConfig {
  /** 仅允许 http / https */
  url: string;
}

/**
 * 运行时配置。
 * 解释器路径在配置时探测并落库（不用裸命令，避免 nvm / uv 版本漂移）。
 */
export interface Runtime {
  kind: RuntimeKind;
  /** 解释器绝对路径；留空表示自动探测 */
  interpreter?: string;
  /** 探测到的版本，仅展示与变更检测用 */
  version?: string;
  /** 入口：python/node 为脚本路径；java 为源文件 / jar / 主类 / 模块名 */
  entry?: string;
  /** java 入口形态 */
  entryKind?: JavaEntryKind;
  /** VM 参数：java -Xmx/-D、node --max-old-space-size、python -X */
  vmArgs?: string[];
  /** java -cp */
  classpath?: string[];
  /** java -p（模块化） */
  modulePath?: string[];
  /** 额外环境变量；由 resolveRuntime 分层合并 */
  env?: Record<string, string>;
}

/** 解析后的完整运行时（参数注入前的最终形态） */
export interface ResolvedRuntime {
  kind: RuntimeKind;
  interpreter: string;
  vmArgs: string[];
  classpath: string[];
  modulePath: string[];
  entry: string;
  entryKind?: JavaEntryKind;
  env: Record<string, string>;
  /** 探测到的版本，仅展示用 */
  version?: string;
}

/** 参数传递给脚本的方式 */
export type ParamInject = 'env' | 'positional' | 'flag' | 'template';

/** 参数来源：自动识别 / 手工添加 */
export type ParamOrigin = 'auto' | 'manual';

/** 工具/步骤参数定义 */
export interface ToolParam {
  /** 变量名，脚本里引用的名字 */
  name: string;
  /** 表单显示名 */
  label?: string;
  description?: string;
  type: 'string' | 'number' | 'boolean' | 'enum' | 'path' | 'secret';
  required: boolean;
  /** user = 启动时弹窗询问；fixed = 配置期写死，不问用户 */
  mode: 'user' | 'fixed';
  /** 启动弹窗的预填值 */
  default?: string;
  /** mode=fixed 时的固定值 */
  value?: string;
  /** type=enum 的候选项 */
  options?: string[];
  inject?: ParamInject;
  pattern?: string;
  min?: number;
  max?: number;
  origin?: ParamOrigin;
  /** 派生快照专用：secret 参数回源标记（不落工具库；执行前由来源工具回填） */
  secretRef?: boolean;
}

/**
 * 工具级运行环境覆盖。
 * locked=true 时 resolved 是完整快照，解析链不再读取系统默认。
 */
export interface ToolRuntimeOverride {
  locked: boolean;
  lockedAt: number;
  resolved: ResolvedRuntime;
  /** 锁定时所依据的系统版本，仅用于提示差异，不参与解析 */
  basedOn?: { settingsVersion: number; detectedAt: number };
}

/** 终端展示方式 */
export type DisplayType = 'background' | 'foreground';

/** 步骤失败策略 */
export type OnFailType = 'abort' | 'continue';

/** 脚本生命周期：daemon=拉起即返回（默认）；once=等待退出并按退出码判定 */
export type ScriptLifecycle = 'daemon' | 'once';

/** 平台变体的键：Windows / POSIX（macOS + Linux） */
export type PlatformKey = 'win' | 'posix';

/** 步骤的平台变体：只覆盖需要随平台不同的字段 */
export interface StepVariant {
  command?: string;
  shell?: ShellType;
  /** 语言模式的程序入口（.py/.js/.java/.class/.jar/module） */
  entry?: string;
  entryKind?: JavaEntryKind;
  type?: StepType;
  cwd?: string;
  timeout?: number;
  display?: DisplayType;
  onFail?: OnFailType;
  runtime?: Runtime;
}

/** 流水线步骤 */
export interface Step {
  /** 步骤名 */
  name: string;
  /** 步骤来源 */
  type: StepType;
  /** 脚本路径（script-file）或内联命令（inline） */
  command: string;
  /** 解释器（shell 类脚本使用） */
  shell: ShellType;
  /** 运行时配置（python/node/java）；缺省视为 shell，兼容旧数据 */
  runtime?: Runtime;
  /** 平台变体；执行时按当前平台覆盖上面的字段 */
  variants?: Partial<Record<PlatformKey, StepVariant>>;
  /** 工作目录（可选） */
  cwd?: string;
  /** 超时秒数 */
  timeout: number;
  /** 后台/前台终端 */
  display: DisplayType;
  /** 失败策略 */
  onFail: OnFailType;
  /** 生命周期；缺省视为 daemon，保持升级前行为 */
  lifecycle?: ScriptLifecycle;
}

/** 脚本流水线（启动/停止/检查均为此结构） */
export interface Pipeline {
  steps: Step[];
}

// ============================================================
// 流水线编排（业务流水线，与上面的脚本流水线 Pipeline 区分）
// ============================================================

/** 流水线步骤内脚本的来源 */
export type PipelineScriptSource = 'tool' | 'inline';

/** 步骤内多脚本的执行方式 */
export type PipelineStepMode = 'serial' | 'parallel';

/** 步骤内的一个脚本 */
export interface PipelineScript {
  /** 脚本实例唯一标识（uuid，流水线内唯一） */
  id: string;
  source: PipelineScriptSource;
  /** source=tool：引用的工具 id（执行期解析最新脚本，不复制内容） */
  toolId?: string;
  /** 展示名快照（工具名或内联脚本名），工具删除后仍可展示 */
  label: string;
  /** source=inline：脚本定义，结构与工具命令行步骤一致 */
  step?: Step;
  /** source=inline：内联脚本的参数定义（与 Tool.command.params 同构） */
  params?: ToolParam[];
  /** 步骤级参数值（key=参数名）；未设置值的参数在执行时必填 */
  args?: Record<string, string>;
  /** 内联脚本的个性化运行环境（锁定快照；复用工具的 runtimeOverride 语义） */
  runtimeOverride?: ToolRuntimeOverride;
  /** 服务端只读：source=tool 时引用的工具是否存在（不落库） */
  available?: boolean;
}

/** 流水线的一个步骤 */
export interface PipelineStep {
  id: string;
  name: string;
  /** 步骤类型（可扩展）；当前仅 'script' */
  kind: string;
  /** 步骤内多脚本执行方式；单脚本时忽略 */
  mode: PipelineStepMode;
  scripts: PipelineScript[];
  /** 预留：非 script 类型的专属配置 */
  config?: Record<string, unknown>;
  /** 步骤失败策略（非脚本步骤使用；缺省 abort） */
  onFail?: OnFailType;
}

/** 是否为语言内联代码步骤（shell 内联命令不算） */
export function isInlineCodeStep(step: Step): boolean {
  return step.type === 'inline' && (step.runtime?.kind ?? 'shell') !== 'shell';
}

/** 流水线实体 */
export interface PipelineDef {
  id: string;
  name: string;
  description: string;
  risk?: RiskLevel;
  pinned?: boolean;
  favorite?: boolean;
  category?: string;
  sortOrder?: number;
  steps: PipelineStep[];
  createdAt: number;
  updatedAt: number;
}

/** 流水线执行状态 */
export type PipelineRunStatus = 'running' | 'succeeded' | 'failed' | 'cancelled';

/** 步骤 / 脚本执行单元状态 */
export type PipelineUnitStatus =
  | 'pending'
  | 'running'
  | 'awaitingInput'
  | 'succeeded'
  | 'failed'
  | 'cancelled';

/** 单个脚本执行记录 */
export interface PipelineScriptRun {
  scriptId: string;
  label: string;
  status: PipelineUnitStatus;
  startedAt?: number;
  endedAt?: number;
  exitCode?: number;
  error?: string;
  /** 日志文件绝对路径 */
  logPath?: string;
  /** 只读：非脚本步骤的虚拟动作（scriptId = step.id），读取方不得按脚本表反查 */
  virtual?: boolean;
}

/** 单个步骤执行记录 */
export interface PipelineStepRun {
  stepId: string;
  index: number;
  name: string;
  kind: string;
  status: PipelineUnitStatus;
  startedAt?: number;
  endedAt?: number;
  error?: string;
  scripts: PipelineScriptRun[];
}

/** 一次流水线执行记录 */
export interface PipelineRun {
  id: string;
  pipelineId: string;
  pipelineName: string;
  status: PipelineRunStatus;
  currentStepIndex: number;
  totalSteps: number;
  startedAt: number;
  endedAt?: number;
  error?: string;
  steps: PipelineStepRun[];
  /** 服务端读取时附加：服务重启后仍为 running 的记录（不落库） */
  interrupted?: boolean;
}

/** WS 增量事件负载 */
export interface PipelineRunProgress {
  runId: string;
  pipelineId: string;
  status: PipelineRunStatus;
  currentStepIndex: number;
  totalSteps: number;
  /** 本次增量涉及的步骤（整体快照，体积小） */
  step?: PipelineStepRun;
  /** 日志增量（仅在有新增行时携带） */
  log?: { stepId: string; scriptId: string; line: string };
}

/** 执行期需要用户选择打开方式（挂起等待） */
export interface PipelineOpenWithRequest {
  runId: string;
  stepId: string;
  scriptId: string;
  options: { label: string; command: string }[];
}

/** 执行前需用户填写的参数 */
export interface PipelineRequiredParam {
  /** `${scriptId}.${paramName}` */
  key: string;
  scriptId: string;
  stepId: string;
  stepName: string;
  scriptLabel: string;
  param: ToolParam;
}

/** 预执行：单个脚本结果（草稿执行，不落库） */
export interface PreviewScriptResult {
  scriptId: string;
  label: string;
  status: 'succeeded' | 'failed' | 'skipped';
  exitCode?: number | null;
  /** sys: 协议串 */
  error?: string;
  log: string;
  durationMs: number;
}

/** 预执行：单个步骤结果 */
export interface PreviewStepResult {
  stepId: string;
  name: string;
  status: 'succeeded' | 'failed';
  scripts: PreviewScriptResult[];
}

/** 预执行整体结果 */
export interface PreviewResult {
  ok: boolean;
  steps: PreviewStepResult[];
}

/** 可用步骤类型描述（前端仅展示已注册类型） */
export interface PipelineStepKindInfo {
  kind: string;
  /** i18n key，前端翻译 */
  labelKey: string;
}

/** 检查项类型 */
export type HealthCheckType = 'url' | 'script' | 'port';

/** 健康检查项 */
export interface HealthCheck {
  type: HealthCheckType;
  /** url 检查的地址；port 检查的 host:port；script 检查的命令 */
  target: string;
  /** 检查间隔（秒） */
  interval: number;
  /** 超时（秒） */
  timeout: number;
}

/** 模块（项目） */
export interface Module {
  id: string;
  name: string;
  description: string;
  /** 别名（用于搜索） */
  aliases: string[];
  /** 启动流水线 */
  start: Pipeline;
  /** 停止流水线 */
  stop: Pipeline;
  /** 健康检查项 */
  healthChecks: HealthCheck[];
  /** 启动就绪后新 tab 打开的地址 */
  openUrl?: string;
  /** 是否置顶（置顶项排最前并醒目标识） */
  pinned?: boolean;
  /** 是否收藏（显示在模块页顶部收藏区） */
  favorite?: boolean;
  /** 分类名；空表示未分类 */
  category?: string;
  /** 排序权重（小的在前；同分组内生效） */
  sortOrder?: number;
  /** 创建时间 */
  createdAt: number;
  /** 更新时间 */
  updatedAt: number;
}

/** 工具类型 */
export type ToolType = 'command' | 'file' | 'app' | 'bookmark';

/** 工具危险程度：高 / 中 / 低；未设置则不标识 */
export type RiskLevel = 'high' | 'medium' | 'low';

/** 工具 */
export interface Tool {
  id: string;
  name: string;
  description: string;
  aliases: string[];
  type: ToolType;
  /** command：脚本流水线；file：路径；app：应用标识 */
  bookmark?: {
    /** 书签 URL */
    url: string;
    /** 来源浏览器（可选，导入时记录） */
    browser?: string;
    /** 原书签文件夹路径（可选） */
    folder?: string;
    /** 收藏图标（可选，data URL 或路径） */
    icon?: string;
  };
  command?: {
    start: Pipeline;
    stop: Pipeline;
    healthChecks: HealthCheck[];
    /** 启动弹窗收集的参数定义 */
    params?: ToolParam[];
    /** 保存时记录的脚本指纹，用于检测脚本已变更 */
    scriptFingerprint?: { path: string; mtimeMs: number; size: number; at: number };
  };
  file?: {
    path: string;
    /** 自定义打开方式（无默认打开方式时持久化用户选择） */
    openWith?: string;
  };
  app?: {
    /** 应用标识（bundleId / exe 路径等） */
    appId: string;
    /** 自定义显示名（可选） */
    displayName?: string;
    /** 图标（可选，base64 或路径） */
    icon?: string;
  };
  /** 危险程度（高/中/低）；未设置则不显示标识 */
  risk?: RiskLevel;
  /** 是否置顶（置顶项排最前并醒目标识） */
  pinned?: boolean;
  /** 是否收藏（显示在工具页顶部收藏栏） */
  favorite?: boolean;
  /** 分类名；空表示未分类 */
  category?: string;
  /** 工具级运行环境覆盖；存在且 locked 时冻结为快照 */
  runtimeOverride?: ToolRuntimeOverride;
  /** 服务端计算的运行时状态提示（不落库） */
  runtimeStatus?: { scriptChanged: boolean; settingsChanged: boolean };
  /** 排序权重（小的在前；同分组内生效） */
  sortOrder?: number;
  createdAt: number;
  updatedAt: number;
}

/** 运行状态 */
export type RuntimeStatus = 'stopped' | 'starting' | 'running' | 'stopping' | 'error';

/** 模块运行状态 */
export interface ModuleStatus {
  moduleId: string;
  status: RuntimeStatus;
  /** 各健康检查的最近结果 */
  checks: { target: string; healthy: boolean; lastChecked: number }[];
  /** 当前执行到的步骤名 */
  currentStep?: string;
  /** 最近一次错误信息 */
  error?: string;
}

/** 主题模式 */
export type ThemeMode = 'light' | 'dark' | 'system';

/** 导航位置 */
export type NavPosition = 'left' | 'top';

/** 各语言默认运行环境（系统级） */
export interface RuntimeSettings {
  /** 各语言默认解释器；留空 = 自动探测 */
  interpreters?: Partial<Record<RuntimeKind, string>>;
  /** 各语言默认 VM 参数 */
  vmArgs?: Partial<Record<RuntimeKind, string[]>>;
  /** 各语言默认环境变量 */
  env?: Partial<Record<RuntimeKind, Record<string, string>>>;
  /** 所有语言都追加的通用环境变量 */
  commonEnv?: Record<string, string>;
  /** 解释器探测结果缓存（只读展示） */
  detected?: Partial<Record<RuntimeKind, { path: string; version: string; checkedAt: number }>>;
  /**
   * 本机用户主目录（必填，脚本执行时 ${WB_HOME} 替换为此值）。
   * 作为执行期例外：锁定工具同样读取当前值，不进 runtimeOverride 快照。
   */
  home?: {
    /** 实际生效路径（检测带出或用户编辑） */
    path: string;
    /** 来源：自动检测 / 用户自定义 */
    source: 'detected' | 'custom';
    /** 检测时间 */
    checkedAt?: number;
  };
  /** 期望使用的本机已安装版本（node/python），留空则自动选择 */
  versions?: Partial<Record<'node' | 'python', string>>;
}

/** 设置 */
export interface Settings {
  theme: ThemeMode;
  navPosition: NavPosition;
  /** 系统级运行环境默认；从未个性化的工具跟随它 */
  runtime?: RuntimeSettings;
  /** 每次 runtime 配置变更自增，供快照提示差异 */
  settingsVersion?: number;
  /** 模块分类显示顺序（分类名数组；未分类用空串 '' 表示） */
  moduleCategoryOrder?: string[];
  /** 工具分类显示顺序 */
  toolCategoryOrder?: string[];
  /** 流水线分类显示顺序 */
  pipelineCategoryOrder?: string[];
  /** 智能体设置（生效智能体 / 默认模型与权限） */
  agent?: AgentSettings;
  /** 技能同步设置（层级 / 启用智能体后自动同步） */
  skillSync?: SkillSyncSettings;
  /** 界面语言 */
  language?: UILanguage;
  /** 查找与索引（默认检索目录 / 内容检索开关 / 索引清单） */
  search?: SearchSettings;
}

/** 界面语言 */
export type UILanguage = 'zh' | 'en';

/** 重排请求：提交完整的分组顺序与分类顺序 */
export interface ReorderPayload {
  kind: 'module' | 'tool' | 'pipeline';
  /** 分类顺序（'' 代表未分类） */
  categoryOrder: string[];
  /** 条目顺序：key 为 id，value 为组内序号 */
  order: Record<string, number>;
}

/** API 统一错误结构 */
export interface ApiError {
  code: string;
  message: string;
  details?: unknown;
}

/** 批量执行单项 */
export interface ToolBatchItem {
  id: string;
  args?: Record<string, string>;
}

/** 批量执行进度（WS 推送） */
export interface ToolBatchProgress {
  batchId: string;
  done: number;
  total: number;
  /** 刚完成的工具 id */
  id: string;
  ok: boolean;
  /** 失败 / 取消 / 超时说明（成功时为空） */
  message?: string;
  /** 该项是否被取消（未执行） */
  cancelled?: boolean;
  /** 命令类工具的运行记录 id（供前端查询真实执行结果） */
  runId?: string;
  /** 失败时参数替换后的脚本 */
  script?: string;
}

/** 命令类工具的真实执行状态 */
export type ToolRunStatus = 'running' | 'succeeded' | 'failed';

/** 命令类工具的运行记录（落盘后可跨服务重启查询执行记录） */
export interface ToolRunRecord {
  id: string;
  toolId: string;
  toolName: string;
  status: ToolRunStatus;
  startedAt: number;
  endedAt?: number;
  exitCode?: number;
  /** 失败说明（sys: 协议串） */
  error?: string;
  /** 参数替换后的实际脚本 */
  script?: string;
  /** 最近输出片段（截断） */
  outputTail?: string;
  /** 完整输出日志是否因超过上限被截断 */
  logTruncated?: boolean;
}

/** 批量执行提交结果 */
export interface ToolBatchStartResult {
  batchId: string;
  /** 已入队数量 */
  queued: number;
  /** 去重 / 跳过数量 */
  skipped: number;
}

/** WebSocket 事件 */
export type WsEvent =
  | { type: 'status'; payload: ModuleStatus }
  | { type: 'hello'; payload: { serverTime: number } }
  | { type: 'tool.batch'; payload: ToolBatchProgress }
  | { type: 'pipeline.run'; payload: PipelineRunProgress }
  | { type: 'pipeline.openWithRequired'; payload: PipelineOpenWithRequest }
  | { type: 'search.index.progress'; payload: IndexStatus };

/** 搜索查询参数 */
export interface SearchQuery {
  q: string;
  /** 搜索范围：module / tool / pipeline / all */
  scope?: 'module' | 'tool' | 'pipeline' | 'all';
}

/** 搜索结果条目 */
export interface SearchResultItem {
  kind: 'module' | 'tool' | 'pipeline';
  id: string;
  name: string;
  description: string;
  /** 匹配得分 */
  score: number;
  /** 命中原因（拼音/模糊/精确） */
  matchedBy: 'exact' | 'fuzzy' | 'pinyin';
}

// ============================================================
// 运行状态探测
// ============================================================

/** 空闲探测间隔：无运行中目标时降低轮询频率（模块空闲监测与工具 app 状态检查共用） */
export const IDLE_PROBE_INTERVAL_MS = 60000;

// ============================================================
// 智能体（Agent CLI）
// ============================================================

/** 已接入的智能体标识（新增智能体时同步这里与 registry） */
export const AGENT_IDS = ['claude', 'workbuddy-code', 'codex', 'qoder', 'trae', 'dsh'] as const;
export type AgentId = (typeof AGENT_IDS)[number];

/** 模型清单来源 */
export type AgentModelSource = 'dynamic-cli' | 'config-file' | 'static' | 'none';

/** 能力声明：UI 据此决定可开哪些模式、能渲染哪些块 */
export interface AgentCapabilities {
  chat: boolean;
  terminal: boolean;
  resume: boolean;
  streaming: boolean;
  thinking: boolean;
  toolCalls: boolean;
  commandLog: boolean;
  modelSource: AgentModelSource;
  /** 是否允许用户手输模型名 */
  allowCustomModel: boolean;
  reasoningEffort: boolean;
  /** 用量可获取的字段；缺失字段一律不显示，不写 0 */
  usage: { tokens: boolean; cost: boolean; credits: boolean; duration: boolean };
}

/** 探测结果（绿点 / 灰点） */
export interface AgentAvailability {
  id: AgentId;
  displayName: string;
  vendor: string;
  description: string;
  available: boolean;
  path?: string;
  version?: string;
  /** 不可用原因 / 附加提示（未安装、未登录、版本探测失败…） */
  reason?: string;
  /** 原因代码：前端据此做 i18n，reason 作为兜底与详情 */
  reasonCode?: 'not_installed' | 'probe_failed' | 'detect_failed';
  capabilities: AgentCapabilities;
}

/** 单个模型选项 */
export interface AgentModelOption {
  id: string;
  label: string;
  description?: string;
  isDefault?: boolean;
}

/** 模型清单 */
export interface AgentModelList {
  source: AgentModelSource;
  items: AgentModelOption[];
  allowCustom: boolean;
  fetchedAt: number;
  /** 取不到时的说明（如「该 CLI 未提供模型列表，可手动输入」） */
  note?: string;
}

/** 权限风险等级 */
export type PermissionRisk = 'safe' | 'medium' | 'danger';

/** 权限选项 */
export interface AgentPermissionOption {
  id: string;
  label: string;
  risk: PermissionRisk;
  description: string;
}

/** 斜杠命令可映射的工作台动作 */
export type AgentSlashAction =
  | 'model'
  | 'permission'
  | 'folder'
  | 'agent'
  | 'new'
  | 'history'
  | 'copy'
  | 'stop'
  | 'file'
  | 'skill';

/** 当前智能体已同步的技能（供 / 菜单列出并调用） */
export interface AgentSkillSummary {
  name: string;
  description: string;
  version?: string;
  /** 技能目录绝对路径 */
  path: string;
  /** 来源层级：项目级 / 用户级 */
  source: 'project' | 'user';
}

/** 某智能体支持的斜杠命令（按 CLI 实际能力列出） */
export interface AgentSlashCommand {
  /** 命令名，不含斜杠 */
  id: string;
  description: string;
  /**
   * action：工作台可直接执行（无头模式等价能力）；
   * cli-only：仅 CLI 交互终端支持，列出但不可执行。
   */
  kind: 'action' | 'cli-only';
  /** kind=action 时的工作台动作 */
  action?: AgentSlashAction;
}

/** 某智能体的可选项（模型 + 权限 + 斜杠命令） */
export interface AgentOptionsPayload {
  models: AgentModelList;
  permissions: AgentPermissionOption[];
  /** 该智能体支持的斜杠命令（未提供时前端回落到通用动作） */
  slashCommands: AgentSlashCommand[];
}

/** 聊天中携带的图片（base64，不含 data: 前缀） */
export interface AgentImage {
  mediaType: string;
  data: string;
}

/** 用户随消息发送的图片（data URL 形式，前端粘贴得到） */
export interface AgentImageInput {
  name: string;
  /** 形如 data:image/png;base64,xxxx */
  dataUrl: string;
}

/** 工具调用大类，前端据此选图标与展示模板 */
export type ToolKind =
  | 'bash'
  | 'read'
  | 'write'
  | 'edit'
  | 'search'
  | 'mcp'
  | 'task'
  | 'web'
  | 'other';

/** 用量（各家字段映射见方案第九章）；缺失字段用 undefined，绝不写 0 */
export interface AgentUsage {
  inputTokens?: number;
  outputTokens?: number;
  cacheReadTokens?: number;
  cacheCreationTokens?: number;
  reasoningTokens?: number;
  costUsd?: number;
  credits?: number;
  costBasis?: 'reported' | 'estimated' | 'unknown';
  durationMs?: number;
  apiDurationMs?: number;
  ttftMs?: number;
  numTurns?: number;
  modelUsage?: Record<
    string,
    {
      inputTokens?: number;
      outputTokens?: number;
      cacheReadTokens?: number;
      cacheCreationTokens?: number;
      costUsd?: number;
      credits?: number;
      contextWindow?: number;
      maxOutputTokens?: number;
    }
  >;
  source: 'reported' | 'partial' | 'unavailable';
}

/** 归一化后的聊天事件：核心层与 UI 只认这个 */
export type AgentChatEvent =
  | { type: 'user.message'; text: string }
  | {
      type: 'session.started';
      agentId: string;
      sessionId?: string;
      model?: string;
      permissionMode?: string;
    }
  | {
      type: 'env.info';
      cliVersion?: string;
      model?: string;
      permissionMode?: string;
      cwd?: string;
      tools?: string[];
      mcpServers?: { name: string; status: string }[];
    }
  | { type: 'turn.started' }
  | { type: 'turn.completed'; usage?: AgentUsage }
  | { type: 'turn.failed'; message: string }
  | { type: 'message.delta'; text: string }
  | { type: 'message.completed'; text: string }
  | { type: 'thinking.delta'; text: string }
  | { type: 'thinking.completed'; text: string }
  | { type: 'tool.call'; id: string; name: string; kind: ToolKind; title?: string; input?: unknown }
  | { type: 'tool.result'; id: string; ok: boolean; output?: string; truncated?: boolean; images?: AgentImage[] }
  | { type: 'command.started'; id: string; command: string; cwd?: string }
  | { type: 'command.output'; id: string; chunk: string }
  | { type: 'command.finished'; id: string; exitCode?: number }
  | { type: 'file.change'; id: string; path: string; change: 'add' | 'modify' | 'delete'; diff?: string }
  | { type: 'todo.updated'; items: { text: string; done: boolean }[] }
  | { type: 'subagent.status'; id: string; name: string; status: string; detail?: string }
  | { type: 'usage'; usage: AgentUsage }
  | { type: 'log'; level: 'info' | 'warn' | 'error'; text: string }
  | { type: 'error'; message: string; code?: string }
  | { type: 'raw'; line: string };

/** 交互方式 */
export type AgentChatMode = 'chat' | 'terminal';

/** 技能同步层级：项目级（当前工作台目录）/ 用户级（全局）/ 两者 */
export type SkillSyncScope = 'project' | 'user' | 'both';

/** 技能同步设置 */
export interface SkillSyncSettings {
  scope: SkillSyncScope;
  /** 启用智能体成功后是否自动同步技能 */
  autoOnActivate: boolean;
}

/** 单个技能的同步动作 */
export type SkillSyncAction = 'created' | 'updated' | 'skipped' | 'conflict' | 'unsupported' | 'error';

/** 单个技能的同步结果 */
export interface SkillSyncItem {
  name: string;
  version: string;
  action: SkillSyncAction;
  /** 实际写入 / 冲突所在的技能目录 */
  targetPath?: string;
  /** 附加说明（不支持原因 / 错误信息 / 跳过原因） */
  message?: string;
}

/** 版本冲突（目标已存在且版本不同，不静默覆盖） */
export interface SkillSyncConflict {
  name: string;
  sourceVersion: string;
  targetVersion: string;
  targetPath: string;
}

/** 共享脚本（_shared）的同步结果：按目标根一条 */
export interface SkillSyncSharedItem {
  action: SkillSyncAction;
  /** 目标 `_shared` 目录 */
  path: string;
  /** 附加说明（如旧版本备份位置） */
  message?: string;
}

/** 技能同步结果 */
export interface SkillSyncResult {
  agentId: AgentId;
  scope: SkillSyncScope;
  /** 实际写入的技能根目录（scope=both 时两条） */
  targetDirs: string[];
  items: SkillSyncItem[];
  /** 共享脚本（_shared）同步状态；源目录没有 _shared 时为空 */
  shared: SkillSyncSharedItem[];
  /** 成功写入（created + updated）数量 */
  synced: number;
  /** 跳过（skipped + unsupported）数量 */
  skipped: number;
  conflicts: SkillSyncConflict[];
  errors: { name: string; message: string }[];
}

// ---------- 删除备份（最近删除） ----------

/** 可备份的实体类型 */
export type BackupKind = 'tool' | 'pipeline' | 'note' | 'notebook' | 'module';

/** 单个备份文件内容（服务端写入 data/backups/<kind>-<id>-<ts>.json） */
export interface BackupRecord {
  version: 1;
  kind: BackupKind;
  /** 删除前实体的 id */
  entityId: string;
  /** 展示名 */
  name: string;
  deletedAt: number;
  /** 删除前的完整实体快照 */
  entity: Record<string, unknown>;
}

/** 最近删除列表项 */
export interface BackupSummary {
  /** 备份文件名（不含目录，用于恢复 / URL 编码） */
  file: string;
  kind: BackupKind;
  entityId: string;
  name: string;
  deletedAt: number;
  size: number;
}

export interface BackupListResult {
  items: BackupSummary[];
  /** 当前备份持久目录（实际绝对路径） */
  dir: string;
  /** 按设置中的本机 Home 目录缩写后的展示路径（如 ~/tools/...） */
  displayDir?: string;
  /** 当前设置中的本机 Home 目录（若有） */
  home?: string;
}

/** 批量永久删除删除备份的结果 */
export interface BackupBatchDeleteResult {
  /** 实际删除的备份文件数 */
  deleted: number;
  /** 提交时已不存在的备份文件名（去重后按提交顺序） */
  missing: string[];
}

/** 单个智能体的设置 */
export interface AgentPerAgentSettings {
  /** '' / undefined = 跟随 CLI 默认 */
  model?: string;
  permissionMode?: string;
  reasoningEffort?: string;
  extraArgs?: string[];
  env?: Record<string, string>;
  cwd?: string;
}

// ---------- 超级笔记 ----------

/** 笔记颜色键：可扩展，新增颜色只需追加常量 + 一条 CSS 类 */
export type NoteColorKey =
  | 'red'
  | 'orange'
  | 'yellow'
  | 'green'
  | 'teal'
  | 'blue'
  | 'purple'
  | 'pink'
  | 'gray';

export const NOTE_COLOR_KEYS: readonly NoteColorKey[] = [
  'red',
  'orange',
  'yellow',
  'green',
  'teal',
  'blue',
  'purple',
  'pink',
  'gray',
];

/** 笔记本（独立实体） */
export interface Notebook {
  id: string;
  name: string;
  /** 颜色标识；undefined = 无标识 */
  color?: NoteColorKey;
  sortOrder?: number;
  createdAt: number;
  updatedAt: number;
}

/** 笔记（含正文；正文由服务端从 .md 文件读入） */
export interface Note {
  id: string;
  name: string;
  description: string;
  /** Markdown 正文；上限 524288 字符 */
  body: string;
  /** 只读标记：正文文件缺失时为 true（不落库） */
  bodyMissing?: boolean;
  color?: NoteColorKey;
  favorite?: boolean;
  pinned?: boolean;
  /** 所属笔记本；undefined = 未归属 */
  notebookId?: string;
  sortOrder?: number;
  createdAt: number;
  updatedAt: number;
  /** 是否可执行（缺省视为 false）；执行入口显隐与服务端准入的唯一依据 */
  executable?: boolean;
  /** 执行配置（仅详情返回；列表摘要不含，避免列表响应膨胀） */
  execConfig?: NoteExecConfig;
}

/** 列表用摘要（不含正文与执行配置） */
export type NoteSummary = Omit<Note, 'body' | 'bodyMissing' | 'execConfig'>;

/** 笔记级执行配置（存 SQLite `exec_config`，不写正文） */
export interface NoteExecConfig {
  /** 按语言各存一份锁定快照；locked=true 的语言执行时不再读系统默认 */
  runtimeOverrides?: Partial<Record<ExecLanguage, ToolRuntimeOverride>>;
  /** 按语言选择的解释器绝对路径（python/js）；未设置跟随系统默认 */
  interpreters?: Partial<Record<ExecLanguage, string>>;
  /** 笔记「高级」选中的 JDK 路径（绝对路径），优先于 runtimeOverrides.java */
  javaHome?: string;
  /** 执行时注入的环境变量 */
  env?: Record<string, string>;
  /** 启动参数 */
  programArgs?: string[];
  /** 工作目录（绝对路径）；省略默认笔记根目录 */
  cwd?: string;
  /** 单块超时覆盖；<=0 视为使用默认 */
  timeoutMs?: number;
  /** 保留字段（本期不消费） */
  params?: ToolParam[];
}

/** 执行配置写入入参（PUT /api/notes/:id/exec/config） */
export interface NoteExecConfigInput {
  runtimeOverrides?: Partial<Record<ExecLanguage, ToolRuntimeOverride>>;
  interpreters?: Partial<Record<ExecLanguage, string>>;
  javaHome?: string;
  env?: Record<string, string>;
  programArgs?: string[];
  cwd?: string;
  timeoutMs?: number;
}

/** 检索命中 */
export interface NoteSearchHit {
  note: NoteSummary;
  matchedFields: Array<'name' | 'description' | 'body'>;
  /** 正文命中片段；区间为片段内相对字符下标 [start, end) */
  snippet?: { text: string; ranges: Array<[number, number]> };
  score: number;
}

/** 笔记资源类别：图片 / 通用附件 */
export type NoteAssetKind = 'image' | 'attachment';

/** 导出/导入包资源 */
export interface NoteTransferAsset {
  filename: string;
  mime: string;
  size: number;
  /** base64（不含 data: 前缀） */
  dataBase64: string;
  /** 原始文件名（可含非 ASCII）；缺省 = filename */
  originalName?: string;
  /** 资源类别；缺省 = image */
  kind?: NoteAssetKind;
}

export interface NoteTransferPackage {
  version: 1;
  exportedAt: string;
  notebooks: Notebook[];
  notes: Note[];
  assets: NoteTransferAsset[];
  /** 导出时收集的依赖实体与引用（旧包缺省按空处理） */
  dependencies?: NoteTransferDependencies;
}

export interface NoteImportMetaResult {
  importedNotes: number;
  createdNotebooks: number;
  /** 导出包中的笔记 id → 新笔记 id（阶段二上传资源时用） */
  noteIdMap: Record<string, string>;
}

/* ===== 笔记转移依赖实体（工具/流水线快照、冲突与落地映射） ===== */

/** 工具快照：剔除不可迁移字段，command 仅保留 start/stop/healthChecks/params */
export interface ToolSnapshot {
  /** 导出侧工具 id（用于映射） */
  sourceId: string;
  name: string;
  description?: string;
  aliases?: string[];
  type?: Tool['type'];
  /** 仅 start/stop/healthChecks/params，天然不含 scriptFingerprint */
  command?: Omit<NonNullable<Tool['command']>, 'scriptFingerprint'>;
  file?: Tool['file'];
  app?: Tool['app'];
  bookmark?: Tool['bookmark'];
  risk?: Tool['risk'];
  pinned?: boolean;
  favorite?: boolean;
  category?: string;
}

/** 流水线快照：保留 step.id/script.id（requiredParams key 依赖 script.id），仅剔除 available 等运行时字段 */
export interface PipelineSnapshot {
  sourceId: string;
  name: string;
  description: string;
  risk?: PipelineDef['risk'];
  pinned?: boolean;
  favorite?: boolean;
  category?: string;
  steps: PipelineStep[];
}

/** 正文中检测到的依赖引用 */
export interface NoteDependencyRef {
  /** 导出侧笔记 id */
  noteId: string;
  kind: 'tool' | 'pipeline';
  refBy: 'id' | 'name';
  /** 引用值（id 或 name） */
  refValue: string;
  source: 'exec' | 'embed';
}

/** 导出侧未能解析到本地实体的引用 */
export interface NoteDependencyUnresolved {
  noteId: string;
  kind: 'tool' | 'pipeline';
  refBy: 'id' | 'name';
  refValue: string;
  reason: 'not-found';
}

/** 转移包 dependencies 结构 */
export interface NoteTransferDependencies {
  tools: ToolSnapshot[];
  pipelines: PipelineSnapshot[];
  refs: NoteDependencyRef[];
  unresolved?: NoteDependencyUnresolved[];
}

/** 导入时与本地实体的冲突 */
export interface DependencyConflict {
  kind: 'tool' | 'pipeline';
  sourceId: string;
  name: string;
  matchedBy: 'id' | 'name' | 'both';
  localId: string;
  localName: string;
}

/** 冲突处理策略 */
export interface DependencyResolution {
  kind: 'tool' | 'pipeline';
  sourceId: string;
  strategy: 'skip' | 'overwrite' | 'copy';
}

/** 落地后的实体标识与名称（支撑 id 与 name-only 两类引用改写） */
export interface EntityMapEntry {
  id: string;
  name: string;
}

export interface EntityMap {
  /** sourceId → 本地落地后的 id 与名称 */
  tools: Record<string, EntityMapEntry>;
  pipelines: Record<string, EntityMapEntry>;
}

export interface DependencyApplyResult {
  entityMap: EntityMap;
  created: number;
  updated: number;
  reused: number;
  copied: number;
}

/** 输入形态（服务层对外） */
export interface NotebookInput {
  name: string;
  color?: NoteColorKey | null;
}

export interface NoteInput {
  name: string;
  description?: string;
  body?: string;
  color?: NoteColorKey | null;
  favorite?: boolean;
  pinned?: boolean;
  notebookId?: string | null;
  executable?: boolean;
}

/** 笔记排序提交 */
export interface NoteReorderPayload {
  order: Record<string, number>;
  /** 笔记本分组顺序（id 数组；未归属用 '' 表示，排最后） */
  notebookOrder?: string[];
}

/* ===== 外部笔记工作区（就地读写外部 md 文件夹，永不写入工作台数据库） ===== */

/** 外部工作区中的单个 md 文件引用（仅元信息，不含正文） */
export interface ExternalNoteRef {
  /** 相对工作区根目录的路径（使用 / 分隔） */
  relPath: string;
  /** 文件名（含扩展名） */
  name: string;
  /** 文件修改时间（毫秒时间戳） */
  mtimeMs: number;
  /** 文件体积（字节） */
  size: number;
}

/** 外部工作区文件清单（GET /api/external-notes/:sid/files） */
export interface ExternalWorkspaceFiles {
  /** 工作区根目录绝对路径 */
  root: string;
  files: ExternalNoteRef[];
}

/** 读取单个外部 md 正文（GET /api/external-notes/:sid/file） */
export interface ExternalFileRead {
  body: string;
  /** 读取时的修改时间（毫秒时间戳），作为保存基线 */
  mtimeMs: number;
  /** 原始换行风格，写回时保留 */
  eol: 'lf' | 'crlf';
}

/** 写回外部 md 正文（PUT /api/external-notes/:sid/file） */
export interface ExternalFileWriteInput {
  /** 相对工作区根目录的路径 */
  path: string;
  body: string;
  /** 客户端读取时的 mtimeMs；与服务端当前值不一致时触发 409 冲突 */
  expectedMtimeMs: number;
}

/** 最近打开的外部文件夹（仅存路径与打开时间，不存内容） */
export interface ExternalRecentFolder {
  path: string;
  openedAt: number;
}

/** 智能体设置 */
export interface AgentSettings {
  activeId?: AgentId | null;
  mode: AgentChatMode;
  defaultCwd?: string;
  perAgent?: Partial<Record<AgentId, AgentPerAgentSettings>>;
  /** 单轮最长时长（分钟）；0/undefined = 使用服务端默认（env / 60 分钟） */
  turnTimeoutMin?: number;
}

/** 发起一轮聊天的请求（WS start 帧） */
export interface AgentTurnRequest {
  agentId?: AgentId;
  prompt: string;
  cwd?: string;
  resumeSessionId?: string;
  /** 工作台侧会话 id：缺省时新建会话索引行，已有则追加该轮 */
  appSessionId?: string;
  /** 请求级覆盖：只影响本次发送 */
  model?: string;
  permissionMode?: string;
  reasoningEffort?: string;
  /** 随消息附带的图片（粘贴上传），后端落临时文件后随 prompt 交给 CLI */
  images?: AgentImageInput[];
}

/** WS 服务端消息 */
export type AgentWsServerMessage =
  | {
      type: 'session';
      sessionId: string;
      /** 工作台侧会话 id（落盘索引行），前端持久保存用于续接 */
      appSessionId?: string;
      agentId: string;
      model?: string;
      permissionMode?: string;
    }
  | { type: 'event'; seq: number; event: AgentChatEvent }
  | { type: 'end'; status: 'ok' | 'error' | 'cancelled'; usage?: AgentUsage }
  | { type: 'error'; message: string };

/** WS 客户端消息 */
export type AgentWsClientMessage =
  | { type: 'start'; request: AgentTurnRequest }
  | { type: 'cancel' };

/** 会话历史条目（列表页只查索引） */
export interface AgentSessionSummary {
  id: string;
  agentId: string;
  title: string;
  preview: string;
  /** CLI 侧会话 id（续接用） */
  cliSessionId?: string;
  model?: string;
  permissionMode?: string;
  cwd?: string;
  messageCount: number;
  createdAt: number;
  updatedAt: number;
}

/** 用量总览（仪表盘卡片） */
export interface AgentUsageSummary {
  from: number;
  to: number;
  turns: number;
  okTurns: number;
  errorTurns: number;
  cancelledTurns: number;
  inputTokens?: number;
  outputTokens?: number;
  cacheReadTokens?: number;
  cacheCreationTokens?: number;
  costUsd?: number;
  credits?: number;
  /** 有 token 上报的轮次占比（0..1），没有数据时为 null */
  usageCoverage: number | null;
  avgDurationMs: number | null;
  toolCalls: number;
  commandCalls: number;
  commandFailures: number;
  fileChanges: number;
}

export type { ExecLanguage } from './note-exec';

import type { PipelineStep, PipelineStepKindInfo } from '@workbench/shared';
import { ValidationError } from '../../errors.js';
import type { SettingsService } from '../../services/settings.service.js';
import type { ToolService } from '../../services/tool.service.js';
import type { ToolExecutor } from '../../services/tool.executor.js';
import type { PipelineScriptRunner } from '../../engine/pipeline.script.runner.js';
import type { OpenService } from '../../services/open.service.js';

/** 执行动作的运行时上下文（由 PipelineRunService 每个脚本构造） */
export interface PipelineActionContext {
  runId: string;
  stepIndex: number;
  scriptIndex: number;
  logPath: string;
  onLog: (line: string) => void;
  signal: { cancelled: boolean };
}

/** 一个脚本执行动作的结果 */
export interface PipelineActionResult {
  ok: boolean;
  exitCode?: number | null;
  error?: string;
  /** 需要用户输入（如打开方式）：runAction 挂起等待，收到选择后调用 onInput 恢复 */
  needsInput?: { type: 'openWith'; options: { label: string; command: string }[] };
}

/** 一个脚本执行动作 */
export interface PipelineAction {
  scriptId: string;
  label: string;
  /** 该动作内部已自行经闸门（如委托 ToolExecutor 的非命令工具），runAction 不再重复 acquire */
  selfGated?: boolean;
  run(ctx: PipelineActionContext): Promise<PipelineActionResult>;
  /** run 返回 needsInput 时，用用户选择恢复执行 */
  onInput?(choice: string, ctx: PipelineActionContext): Promise<PipelineActionResult>;
  kill?(): void;
}

/** 步骤执行单元描述（用于建运行记录占位；非脚本步骤为虚拟条目） */
export interface StepDescribeItem {
  scriptId: string;
  label: string;
  virtual?: boolean;
}

/** 步骤类型解析依赖（服务实例，供 handler 闭包捕获） */
export interface KindDeps {
  settings: SettingsService;
  tools: ToolService;
  executor: ToolExecutor;
  runner: PipelineScriptRunner;
  open: OpenService;
  /** 内联代码临时目录 manifest 路径（可选；缺省不做残留登记） */
  inlineManifestPath?: string;
}

/** 步骤类型 handler：保存期归一化 + 执行期解析为动作 */
export interface StepKindHandler {
  kind: string;
  labelKey: string;
  /** 保存期归一化与校验（抛 ValidationError） */
  normalize(step: PipelineStep): PipelineStep;
  /** 执行期解析为动作列表 */
  resolve(step: PipelineStep, deps: KindDeps): Promise<PipelineAction[]>;
  /** 运行记录占位描述；缺省回退到 step.scripts */
  describe?(step: PipelineStep): StepDescribeItem[];
}

/**
 * 步骤类型注册表（开闭原则）。
 * 新增「查询知识库」「执行智能体」等类型 = 新增一个 handler 文件 + 一次 register 调用，
 * PipelineService / PipelineRunService / 路由 / 前端编排容器均无需改动。
 */
export class PipelineStepKindRegistry {
  private readonly handlers = new Map<string, StepKindHandler>();

  register(handler: StepKindHandler): void {
    this.handlers.set(handler.kind, handler);
  }

  get(kind: string): StepKindHandler {
    const handler = this.handlers.get(kind);
    if (!handler) {
      throw new ValidationError(`sys:unknownStepKind:${JSON.stringify({ p1: kind })}`);
    }
    return handler;
  }

  list(): PipelineStepKindInfo[] {
    return [...this.handlers.values()].map((h) => ({ kind: h.kind, labelKey: h.labelKey }));
  }
}

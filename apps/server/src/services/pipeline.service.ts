import fs from 'node:fs';
import { v4 as uuid } from 'uuid';
import type {
  PipelineDef,
  PipelineRequiredParam,
  PipelineScript,
  PipelineStep,
  PipelineStepKindInfo,
  RiskLevel,
  Tool,
} from '@workbench/shared';
import { Store } from '../store/store.js';
import { NotFoundError, ValidationError } from '../errors.js';
import type { ToolService, ToolInput } from './tool.service.js';
import type { SettingsService } from './settings.service.js';
import { validateParamValues } from './param.validator.js';
import { createLockedOverride } from './runtime.resolver.js';
import { runLogDir } from './pipeline.log.js';
import type { PipelineStepKindRegistry } from '../pipeline/kinds/registry.js';

/** 流水线创建/更新入参 */
export interface PipelineInput {
  name: string;
  description?: string;
  /** undefined=保持；null=清除 */
  risk?: RiskLevel | null;
  pinned?: boolean;
  favorite?: boolean;
  category?: string;
  /** 省略 = 空流水线（spec 允许保存空流水线） */
  steps?: PipelineStep[];
}

const RISK_VALUES: RiskLevel[] = ['high', 'medium', 'low'];

/** 流水线业务逻辑：CRUD、复制、排序、参数收集、另存为工具 */
export class PipelineService {
  constructor(
    private readonly store: Store,
    private readonly tools: ToolService,
    private readonly kinds: PipelineStepKindRegistry,
    private readonly settings: SettingsService,
    /** 日志根目录（可选，用于删除流水线时清理日志） */
    private readonly logRoot?: string,
  ) {}

  /** 列表：为引用工具的脚本附加只读可用性标记（不落库） */
  list(): PipelineDef[] {
    return this.store.listPipelines().map((p) => this.withAvailability(p));
  }

  /** 原始流水线（不附加可用性；内部使用） */
  get(id: string): PipelineDef {
    const p = this.store.getPipeline(id);
    if (!p) throw new NotFoundError('sys:pipelineNotFound');
    return p;
  }

  /** 带可用性标记的流水线（供详情接口/前端展示） */
  getView(id: string): PipelineDef {
    return this.withAvailability(this.get(id));
  }

  async create(input: PipelineInput): Promise<PipelineDef> {
    if (!input.name?.trim()) throw new ValidationError('sys:pipelineNameRequired');
    this.validateRisk(input.risk);
    const steps = await this.normalizeSteps(input.steps ?? []);

    const now = Date.now();
    const maxOrder = this.store.listPipelines().reduce((max, p) => Math.max(max, p.sortOrder ?? 0), 0);
    const pipeline: PipelineDef = {
      id: uuid(),
      name: input.name.trim(),
      description: input.description ?? '',
      risk: input.risk ?? undefined,
      pinned: input.pinned ?? false,
      favorite: input.favorite ?? false,
      category: input.category?.trim() || undefined,
      sortOrder: maxOrder + 1,
      steps,
      createdAt: now,
      updatedAt: now,
    };
    this.store.createPipeline(pipeline);
    return pipeline;
  }

  /**
   * 事务外归一化流水线实体（校验 + 步骤归一化/锁定），不落库。
   * 供依赖落地在同步事务前完成异步准备；existing 存在时保留 id/createdAt/sortOrder。
   */
  async preparePipeline(
    input: PipelineInput,
    options: { existing?: PipelineDef; sortOrder?: number } = {},
  ): Promise<PipelineDef> {
    if (!input.name?.trim()) throw new ValidationError('sys:pipelineNameRequired');
    this.validateRisk(input.risk);
    const steps = await this.normalizeSteps(input.steps ?? []);

    const { existing } = options;
    const now = Date.now();
    const sortOrder =
      existing?.sortOrder ??
      options.sortOrder ??
      this.store.listPipelines().reduce((max, p) => Math.max(max, p.sortOrder ?? 0), 0) + 1;
    return {
      id: existing?.id ?? uuid(),
      name: input.name.trim(),
      description: input.description ?? '',
      risk: input.risk ?? undefined,
      pinned: input.pinned ?? false,
      favorite: input.favorite ?? false,
      category: input.category?.trim() || undefined,
      sortOrder,
      steps,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };
  }

  async update(id: string, input: Partial<PipelineInput>): Promise<PipelineDef> {
    const existing = this.get(id);
    if (input.name !== undefined && !input.name.trim()) {
      throw new ValidationError('sys:pipelineNameRequired');
    }
    const risk = input.risk !== undefined ? input.risk : existing.risk;
    this.validateRisk(risk);
    const steps = input.steps !== undefined ? await this.normalizeSteps(input.steps) : existing.steps;

    const updated: PipelineDef = {
      ...existing,
      name: input.name !== undefined ? input.name.trim() : existing.name,
      description: input.description ?? existing.description,
      risk: risk ?? undefined,
      pinned: input.pinned ?? existing.pinned ?? false,
      favorite: input.favorite ?? existing.favorite ?? false,
      category:
        input.category !== undefined ? input.category.trim() || undefined : existing.category,
      // 编辑不得改变展示顺序：沿用原 sortOrder（对齐 ToolService.update）
      sortOrder: existing.sortOrder,
      steps,
      updatedAt: Date.now(),
    };
    this.store.updatePipeline(updated);
    return updated;
  }

  remove(id: string): void {
    this.get(id);
    // 删除前先取运行记录，用于清理日志目录（best-effort，失败不阻断）
    const runIds = this.logRoot ? this.store.listRuns(id).map((r) => r.id) : [];
    this.store.deletePipeline(id);
    if (this.logRoot) {
      for (const runId of runIds) {
        try {
          fs.rmSync(runLogDir(this.logRoot, runId), { recursive: true, force: true });
        } catch {
          /* 忽略 */
        }
      }
    }
  }

  /** 复制：新 id、步骤/脚本 id 重新生成、toolId 保持、不复制执行记录 */
  async duplicate(id: string, name?: string): Promise<PipelineDef> {
    const src = this.get(id);
    const now = Date.now();
    const maxOrder = this.store.listPipelines().reduce((max, p) => Math.max(max, p.sortOrder ?? 0), 0);
    const dup: PipelineDef = {
      id: uuid(),
      name: name?.trim() || src.name,
      description: src.description,
      risk: src.risk,
      pinned: false,
      favorite: false,
      category: src.category,
      sortOrder: maxOrder + 1,
      steps: src.steps.map((step) => ({
        ...step,
        id: uuid(),
        scripts: step.scripts.map((sc) => {
          const { available: _a, ...rest } = sc;
          return { ...rest, id: uuid() };
        }),
      })),
      createdAt: now,
      updatedAt: now,
    };
    this.store.createPipeline(dup);
    return dup;
  }

  reorder(order: Record<string, number>): void {
    this.store.reorderPipelines(order);
  }

  /**
   * 执行前需用户填写的参数：筛出「步骤级 args 未设值且 mode='user'」的参数，
   * key = `${scriptId}.${paramName}`。
   */
  requiredParams(id: string): PipelineRequiredParam[] {
    return this.requiredParamsOfDef(this.get(id));
  }

  /** 按内存流水线定义计算必填用户参数（fork 派生执行复用；key = `${scriptId}.${paramName}`） */
  requiredParamsOfDef(pipeline: PipelineDef): PipelineRequiredParam[] {
    const result: PipelineRequiredParam[] = [];
    for (const step of pipeline.steps ?? []) {
      for (const script of step.scripts ?? []) {
        const params = this.paramsOf(script);
        for (const param of params) {
          if (param.mode !== 'user') continue;
          const preset = script.args?.[param.name];
          if (preset !== undefined && preset !== '') continue;
          result.push({
            key: `${script.id}.${param.name}`,
            scriptId: script.id,
            stepId: step.id,
            stepName: step.name,
            scriptLabel: script.label,
            param,
          });
        }
      }
    }
    return result;
  }

  /** 内联脚本另存为工具：组装 ToolInput（type=command）→ tools.create */
  async saveScriptAsTool(id: string, scriptId: string): Promise<Tool> {
    const pipeline = this.get(id);
    let target: PipelineScript | undefined;
    for (const step of pipeline.steps) {
      target = step.scripts.find((s) => s.id === scriptId);
      if (target) break;
    }
    if (!target || target.source !== 'inline' || !target.step) {
      throw new NotFoundError('sys:pipelineScriptNotFound');
    }
    const input: ToolInput = {
      name: target.label || target.step.name || 'tool',
      description: '',
      type: 'command',
      command: {
        start: { steps: [target.step] },
        stop: { steps: [] },
        healthChecks: [],
        params: target.params,
      },
      params: target.params,
      // 内联脚本若锁定了个性化运行环境，另存为工具时一并带上锁定意图
      runtimeOverride: target.runtimeOverride ? { locked: target.runtimeOverride.locked } : undefined,
    };
    return this.tools.create(input);
  }

  stepKinds(): PipelineStepKindInfo[] {
    return this.kinds.list();
  }

  // ---------- 内部 ----------

  private paramsOf(script: PipelineScript): NonNullable<PipelineScript['params']> {
    if (script.source === 'inline') return script.params ?? [];
    if (!script.toolId) return [];
    try {
      return this.tools.get(script.toolId).command?.params ?? [];
    } catch {
      return [];
    }
  }

  private withAvailability(p: PipelineDef): PipelineDef {
    return {
      ...p,
      steps: p.steps.map((step) => ({
        ...step,
        scripts: step.scripts.map((script) =>
          script.source === 'tool' ? { ...script, available: this.toolExists(script.toolId) } : script,
        ),
      })),
    };
  }

  private toolExists(toolId?: string): boolean {
    if (!toolId) return false;
    try {
      this.tools.get(toolId);
      return true;
    } catch {
      return false;
    }
  }

  private validateRisk(risk: RiskLevel | null | undefined): void {
    if (risk === undefined || risk === null) return;
    if (!RISK_VALUES.includes(risk)) throw new ValidationError('sys:pipelineRiskInvalid');
  }

  /** 归一化步骤：按 kind 分派 handler.normalize；构建内联脚本锁定快照；校验步骤级参数值；剔除只读 available */
  private async normalizeSteps(steps: PipelineStep[]): Promise<PipelineStep[]> {
    return Promise.all(
      steps.map(async (step) => {
        const handler = this.kinds.get(step.kind || 'script');
        const normalized = handler.normalize(step);
        const scripts = await Promise.all(
          (normalized.scripts ?? []).map(async (sc) => {
            const { available: _a, ...rest } = sc;
            await this.lockInlineScript(rest);
            this.validateScriptArgs(rest);
            return rest;
          }),
        );
        return { ...normalized, scripts };
      }),
    );
  }

  /** 内联脚本勾选了「个性化运行环境」且尚无快照时，按当前系统设置构建锁定快照 */
  private async lockInlineScript(script: PipelineScript): Promise<void> {
    if (script.source !== 'inline' || !script.step) return;
    const override = script.runtimeOverride;
    if (!override?.locked) return;
    if (override.resolved) return; // 已有快照（编辑回写）→ 保持
    script.runtimeOverride = await createLockedOverride(script.step, this.settings.get());
  }

  /**
   * 保存期校验步骤级参数值：仅校验已提供值的类型/枚举/范围/正则，
   * 缺失值允许（执行前一次性收集）。fixed 参数跳过。
   */
  private validateScriptArgs(script: PipelineScript): void {
    if (!script.args) return;
    const params = this.paramsOf(script);
    for (const param of params) {
      if (param.mode === 'fixed') continue;
      const value = script.args[param.name];
      if (value === undefined || value === '') continue;
      // 复用二次校验：单参数、非必填，仅校验已提供值
      validateParamValues([{ ...param, required: false, mode: 'user' }], { [param.name]: value });
    }
  }
}

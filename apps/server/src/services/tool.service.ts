import { v4 as uuid } from 'uuid';
import type { ResolvedRuntime, Runtime, Step, Tool, ToolParam, ToolRuntimeOverride } from '@workbench/shared';
import { Store } from '../store/store.js';
import { NotFoundError, ValidationError } from '../errors.js';
import type { SettingsService } from './settings.service.js';
import { createLockedOverride, resolveForTool, resolveRuntime } from './runtime.resolver.js';
import { validateParamSchema } from './param.validator.js';
import { fingerprintOf, scriptChanged } from './script.fingerprint.js';
import { applyStepVariant } from '../engine/step.variant.js';
import { normalizePipeline } from '../engine/step.normalize.js';

export interface ToolInput {
  name: string;
  description?: string;
  aliases?: string[];
  type: Tool['type'];
  command?: Tool['command'];
  file?: Tool['file'];
  app?: Tool['app'];
  bookmark?: Tool['bookmark'];
  /** 危险程度：undefined=保持，null=清除（不设置） */
  risk?: Tool['risk'] | null;
  pinned?: boolean;
  favorite?: boolean;
  category?: string;
  /** 参数定义（创建/更新时） */
  params?: ToolParam[];
  /**
   * 运行环境覆盖：
   * - 省略 = 保持原有设置
   * - null = 恢复跟随系统默认（解除锁定）
   * - { locked: true } = 把当前步骤运行时 + 系统默认解析成快照并锁定
   * - { locked: false, config } = 校验用户配置，暂不锁定
   */
  runtimeOverride?: { locked: boolean; config?: Runtime } | null;
}

/** 运行时差异项（逐项勾选后同步到快照） */
export interface RuntimeDiffItem {
  key: string;
  current: string;
  system: string;
}

/** 同步时用户勾选要应用的字段 */
export interface RuntimeSyncSelections {
  interpreter?: boolean;
  vmArgs?: boolean;
  classpath?: boolean;
  modulePath?: boolean;
  entry?: boolean;
  env?: Record<string, boolean>;
}

/** 工具业务逻辑：三类工具统一 CRUD */
export class ToolService {
  constructor(
    private readonly store: Store,
    private readonly settings: SettingsService,
  ) {}

  list(): Tool[] {
    return this.store.listTools().map((t) => this.withRuntimeStatus(t));
  }

  get(id: string): Tool {
    const t = this.store.getTool(id);
    if (!t) throw new NotFoundError(`工具不存在: ${id}`);
    return this.withRuntimeStatus(t);
  }

  /** 当前平台下第一步实际执行的命令（用于脚本指纹） */
  private scriptPathOf(steps: Step[] | undefined): string | undefined {
    const first = steps?.[0];
    return first ? applyStepVariant(first).command : undefined;
  }

  /** 计算脚本与系统环境是否变更（只读，不落库） */
  private withRuntimeStatus(tool: Tool): Tool {
    const path = this.scriptPathOf(tool.command?.start.steps);
    const settingsChanged = Boolean(
      tool.runtimeOverride?.locked &&
      (tool.runtimeOverride.basedOn?.settingsVersion ?? 0) < (this.settings.get().settingsVersion ?? 0),
    );
    return {
      ...tool,
      runtimeStatus: {
        scriptChanged: scriptChanged(tool.command?.scriptFingerprint, path),
        settingsChanged,
      },
    };
  }

  async create(input: ToolInput): Promise<Tool> {
    if (!input.name?.trim()) throw new ValidationError('工具名称不能为空');
    this.validateByType(input.type, input);
    validateParamSchema(input.params);

    const now = Date.now();
    // 追加到末尾
    const maxOrder = this.store.listTools().reduce((max, t) => Math.max(max, t.sortOrder ?? 0), 0);
    const tool: Tool = {
      id: uuid(),
      name: input.name.trim(),
      description: input.description ?? '',
      aliases: input.aliases ?? [],
      type: input.type,
      sortOrder: maxOrder + 1,
      createdAt: now,
      updatedAt: now,
    };
    if (input.command) {
      const start = normalizePipeline(input.command.start)!;
      tool.command = {
        ...input.command,
        start,
        stop: normalizePipeline(input.command.stop)!,
        params: input.params,
        scriptFingerprint: fingerprintOf(this.scriptPathOf(start.steps)),
      };
    }
    if (input.file) tool.file = input.file;
    if (input.app) tool.app = input.app;
    if (input.bookmark) tool.bookmark = input.bookmark;
    tool.runtimeOverride = await this.resolveOverride(input, input.command?.start.steps?.[0]);
    tool.risk = input.risk ?? undefined;
    tool.pinned = input.pinned ?? false;
    tool.favorite = input.favorite ?? false;
    tool.category = input.category?.trim() || undefined;
    this.store.createTool(tool);
    return tool;
  }

  /**
   * 事务外归一化工具实体（校验 + 归一化 + 运行时快照），不落库。
   * 供依赖落地在同步事务前完成异步准备；existing 存在时保留 id/createdAt/sortOrder。
   */
  async prepareTool(
    input: ToolInput,
    options: { existing?: Tool; sortOrder?: number } = {},
  ): Promise<Tool> {
    if (!input.name?.trim()) throw new ValidationError('工具名称不能为空');
    this.validateByType(input.type, input);
    validateParamSchema(input.params);

    const { existing } = options;
    const now = Date.now();
    const sortOrder =
      existing?.sortOrder ??
      options.sortOrder ??
      this.store.listTools().reduce((max, t) => Math.max(max, t.sortOrder ?? 0), 0) + 1;
    const tool: Tool = {
      id: existing?.id ?? uuid(),
      name: input.name.trim(),
      description: input.description ?? '',
      aliases: input.aliases ?? [],
      type: input.type,
      sortOrder,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };
    if (input.command) {
      const start = normalizePipeline(input.command.start)!;
      tool.command = {
        ...input.command,
        start,
        stop: normalizePipeline(input.command.stop)!,
        params: input.params,
        scriptFingerprint: fingerprintOf(this.scriptPathOf(start.steps)),
      };
    }
    if (input.file) tool.file = input.file;
    if (input.app) tool.app = input.app;
    if (input.bookmark) tool.bookmark = input.bookmark;
    tool.runtimeOverride = await this.resolveOverride(input, input.command?.start.steps?.[0]);
    tool.risk = input.risk ?? undefined;
    tool.pinned = input.pinned ?? false;
    tool.favorite = input.favorite ?? false;
    tool.category = input.category?.trim() || undefined;
    return tool;
  }

  /** 批量重排（组内序号由前端计算） */
  reorder(order: Record<string, number>): void {
    this.store.reorderTools(order);
  }

  async update(id: string, input: Partial<ToolInput>): Promise<Tool> {
    const existing = this.get(id);
    if (input.name !== undefined && !input.name.trim()) {
      throw new ValidationError('工具名称不能为空');
    }
    const mergedType = input.type ?? existing.type;
    const mergedInput: ToolInput = {
      name: input.name ?? existing.name,
      description: input.description ?? existing.description,
      aliases: input.aliases ?? existing.aliases,
      type: mergedType,
      command: input.command ?? existing.command,
      file: input.file ?? existing.file,
      app: input.app ?? existing.app,
      bookmark: input.bookmark ?? existing.bookmark,
    };
    const risk = input.risk !== undefined ? input.risk : existing.risk;
    this.validateByType(mergedType, mergedInput);
    const params = input.params !== undefined ? input.params : existing.command?.params;
    validateParamSchema(params);

    const updated: Tool = {
      id: existing.id,
      name: mergedInput.name.trim(),
      description: mergedInput.description ?? '',
      aliases: mergedInput.aliases ?? [],
      type: mergedType,
      // 编辑不得改变展示顺序：沿用原有 sortOrder
      sortOrder: existing.sortOrder,
      createdAt: existing.createdAt,
      updatedAt: Date.now(),
    };
    if (mergedInput.command) {
      const start = normalizePipeline(mergedInput.command.start)!;
      updated.command = {
        ...mergedInput.command,
        start,
        stop: normalizePipeline(mergedInput.command.stop)!,
        params,
        scriptFingerprint: fingerprintOf(this.scriptPathOf(start.steps)),
      };
    }
    if (mergedInput.file) updated.file = mergedInput.file;
    if (mergedInput.app) updated.app = mergedInput.app;
    if (mergedInput.bookmark) updated.bookmark = mergedInput.bookmark;
    if (input.runtimeOverride !== undefined) {
      const step = mergedInput.command?.start.steps?.[0];
      updated.runtimeOverride = await this.resolveOverride(input, step) ?? undefined;
    } else {
      updated.runtimeOverride = existing.runtimeOverride;
    }
    updated.risk = risk ?? undefined;
    updated.pinned = input.pinned ?? existing.pinned ?? false;
    updated.favorite = input.favorite ?? existing.favorite ?? false;
    updated.category = input.category !== undefined
      ? input.category.trim() || undefined
      : existing.category;
    this.store.updateTool(updated);
    return updated;
  }

  remove(id: string): void {
    this.get(id);
    this.store.deleteTool(id);
  }

  /** 解析预览：工具当前生效值 vs 按当前系统默认重新解析的值 */
  async runtimePreview(id: string): Promise<{
    locked: boolean;
    current: ResolvedRuntime;
    system: ResolvedRuntime;
  }> {
    const tool = this.get(id);
    const rawStep = tool.command?.start.steps?.[0];
    if (!rawStep) throw new ValidationError('命令工具缺少启动步骤');
    const step = applyStepVariant(rawStep);
    const settings = this.settings.get();
    const current = await resolveForTool(tool, step, settings);
    const system = await resolveRuntime({ settings, step });
    return { locked: Boolean(tool.runtimeOverride?.locked), current, system };
  }

  /** 逐项差异；locked 工具才有意义，未锁定时返回空数组 */
  async runtimeDiff(id: string): Promise<RuntimeDiffItem[]> {
    const tool = this.get(id);
    if (!tool.runtimeOverride?.locked) return [];
    const { current, system } = await this.runtimePreview(id);
    const items: RuntimeDiffItem[] = [];
    const cmp = (key: string, a: unknown, b: unknown) => {
      const va = Array.isArray(a) ? a.join('\n') : String(a ?? '');
      const vb = Array.isArray(b) ? b.join('\n') : String(b ?? '');
      if (va !== vb) items.push({ key, current: va, system: vb });
    };
    cmp('interpreter', current.interpreter, system.interpreter);
    cmp('vmArgs', current.vmArgs, system.vmArgs);
    cmp('classpath', current.classpath, system.classpath);
    cmp('modulePath', current.modulePath, system.modulePath);
    cmp('entry', current.entry, system.entry);
    const keys = [...new Set([...Object.keys(current.env), ...Object.keys(system.env)])];
    for (const k of keys) {
      if (current.env[k] !== system.env[k]) {
        items.push({ key: `env.${k}`, current: current.env[k] ?? '', system: system.env[k] ?? '' });
      }
    }
    return items;
  }

  /** 选择部分差异应用到快照；保持 locked 状态不变 */
  async runtimeSync(id: string, selections: RuntimeSyncSelections): Promise<Tool> {
    const tool = this.get(id);
    if (!tool.runtimeOverride?.locked) throw new ValidationError('sys:runtimeNotLocked');
    const { system } = await this.runtimePreview(id);
    const next = structuredClone(tool.runtimeOverride.resolved);
    if (selections.interpreter) next.interpreter = system.interpreter;
    if (selections.vmArgs) next.vmArgs = structuredClone(system.vmArgs);
    if (selections.classpath) next.classpath = structuredClone(system.classpath);
    if (selections.modulePath) next.modulePath = structuredClone(system.modulePath);
    if (selections.entry) {
      next.entry = system.entry;
      next.entryKind = system.entryKind;
    }
    for (const [k, apply] of Object.entries(selections.env ?? {})) {
      if (!apply) continue;
      if (system.env[k] === undefined) delete next.env[k];
      else next.env[k] = system.env[k];
    }
    const settings = this.settings.get();
    const updated: Tool = {
      ...tool,
      runtimeOverride: {
        ...tool.runtimeOverride,
        resolved: next,
        lockedAt: Date.now(),
        basedOn: {
          settingsVersion: settings.settingsVersion ?? 0,
          detectedAt: settings.runtime?.detected?.[next.kind]?.checkedAt ?? 0,
        },
      },
      updatedAt: Date.now(),
    };
    this.store.updateTool(updated);
    return updated;
  }

  /**
   * 锁定 = 把当前步骤运行时 + 系统默认解析成完整快照。
   * 锁定后 execute/resolve 不再读取系统设置（隔离硬约束）。
   */
  private async resolveOverride(
    input: ToolInput | Partial<ToolInput>,
    step: Step | undefined,
  ): Promise<ToolRuntimeOverride | undefined> {
    const o = input.runtimeOverride;
    if (!o || !o.locked) return undefined;
    return createLockedOverride(step, this.settings.get());
  }

  private validateByType(type: Tool['type'], input: ToolInput): void {
    if (type === 'command' && !input.command) {
      throw new ValidationError('命令工具必须提供启动/停止/检查脚本配置');
    }
    if (type === 'file' && !input.file?.path) {
      throw new ValidationError('文件/文件夹工具必须提供本机路径');
    }
    if (type === 'app' && !input.app?.appId) {
      throw new ValidationError('系统应用工具必须提供应用标识');
    }
    if (type === 'bookmark' && !input.bookmark?.url) {
      throw new ValidationError('书签工具必须提供 URL');
    }
  }
}

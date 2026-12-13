import { v4 as uuid } from 'uuid';
import type { Tool } from '@workbeach/shared';
import { Store } from '../store/store.js';
import { NotFoundError, ValidationError } from '../errors.js';

export interface ToolInput {
  name: string;
  description?: string;
  aliases?: string[];
  type: Tool['type'];
  command?: Tool['command'];
  file?: Tool['file'];
  app?: Tool['app'];
  pinned?: boolean;
  favorite?: boolean;
  category?: string;
}

/** 工具业务逻辑：三类工具统一 CRUD */
export class ToolService {
  constructor(private readonly store: Store) {}

  list(): Tool[] {
    return this.store.listTools();
  }

  get(id: string): Tool {
    const t = this.store.getTool(id);
    if (!t) throw new NotFoundError(`工具不存在: ${id}`);
    return t;
  }

  create(input: ToolInput): Tool {
    if (!input.name?.trim()) throw new ValidationError('工具名称不能为空');
    this.validateByType(input.type, input);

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
    if (input.command) tool.command = input.command;
    if (input.file) tool.file = input.file;
    if (input.app) tool.app = input.app;
    tool.pinned = input.pinned ?? false;
    tool.favorite = input.favorite ?? false;
    tool.category = input.category?.trim() || undefined;
    this.store.createTool(tool);
    return tool;
  }

  /** 批量重排（组内序号由前端计算） */
  reorder(order: Record<string, number>): void {
    this.store.reorderTools(order);
  }

  update(id: string, input: Partial<ToolInput>): Tool {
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
    };
    this.validateByType(mergedType, mergedInput);

    const updated: Tool = {
      id: existing.id,
      name: mergedInput.name.trim(),
      description: mergedInput.description ?? '',
      aliases: mergedInput.aliases ?? [],
      type: mergedType,
      createdAt: existing.createdAt,
      updatedAt: Date.now(),
    };
    if (mergedInput.command) updated.command = mergedInput.command;
    if (mergedInput.file) updated.file = mergedInput.file;
    if (mergedInput.app) updated.app = mergedInput.app;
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
  }
}

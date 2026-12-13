import type { Tool } from '@workbeach/shared';
import type { PlatformAdapter } from '../platform/adapter.js';
import { PipelineRunner } from '../engine/pipeline.runner.js';
import { RuntimeError } from '../errors.js';

/** 文件/系统应用工具的结果 */
export interface OpenResult {
  ok: boolean;
  message: string;
  /** 是否触发「打开方式」选择（无默认打开方式时） */
  needsOpenWith?: boolean;
  openWithOptions?: { label: string; command: string }[];
}

/** 工具执行服务：三类工具的「点击即用」行为 */
export class ToolExecutor {
  private readonly runner: PipelineRunner;

  constructor(private readonly adapter: PlatformAdapter) {
    this.runner = new PipelineRunner(adapter);
  }

  async execute(tool: Tool): Promise<OpenResult> {
    switch (tool.type) {
      case 'command':
        return this.executeCommand(tool);
      case 'file':
        return this.executeFile(tool);
      case 'app':
        return this.executeApp(tool);
      default:
        throw new RuntimeError(`未知工具类型: ${(tool as Tool).type}`);
    }
  }

  private async executeCommand(tool: Tool): Promise<OpenResult> {
    if (!tool.command) throw new RuntimeError('命令工具缺少配置');
    const results = await this.runner.run(tool.command.start);
    const failed = results.find((r) => !r.ok);
    if (failed) {
      return { ok: false, message: failed.error ?? 'sys:startFailed' };
    }
    return { ok: true, message: 'sys:launched' };
  }

  private async executeFile(tool: Tool): Promise<OpenResult> {
    if (!tool.file) throw new RuntimeError('文件工具缺少配置');
    const path = tool.file.path;
    // 用户已配置过打开方式
    if (tool.file.openWith) {
      const { execFile } = await import('node:child_process');
      const { promisify } = await import('node:util');
      const execFileP = promisify(execFile);
      try {
        await execFileP(tool.file.openWith, [path], { shell: true });
        return { ok: true, message: 'sys:opened' };
      } catch {
        // 打开方式失效，回落到默认
      }
    }
    try {
      await this.adapter.openPath(path);
      return { ok: true, message: 'sys:opened' };
    } catch {
      // 无默认打开方式：返回可选项，让前端弹「打开方式」选择
      const options = await this.adapter.listOpenWithOptions(path);
      return {
        ok: false,
        message: 'sys:noOpenWith',
        needsOpenWith: true,
        openWithOptions: options,
      };
    }
  }

  private async executeApp(tool: Tool): Promise<OpenResult> {
    if (!tool.app) throw new RuntimeError('系统应用工具缺少配置');
    try {
      await this.adapter.openApp(tool.app.appId);
      return { ok: true, message: 'sys:opened' };
    } catch (err) {
      return { ok: false, message: (err as Error).message };
    }
  }

  /** 获取系统应用图标 */
  async resolveAppIcon(appId: string): Promise<string | undefined> {
    return this.adapter.resolveAppIcon(appId);
  }

  /** 检测系统应用是否正在运行 */
  async isAppRunning(appId: string): Promise<boolean> {
    return this.adapter.isAppRunning(appId);
  }
}

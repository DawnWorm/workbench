import type { AgentCapabilities, AgentModelList, AgentModelOption, AgentUsage } from '@workbench/shared';
import { ClaudeCompatibleProvider } from '../base/claude-compatible.base.js';
import { runProbeCommand } from '../base/exec.resolver.js';
import { num, obj, type Json, type AgentPermissionDefinition, type OptionsContext } from '../types.js';

/** Qoder CLI：Claude 兼容的 stream-json；模型走 --list-models 动态获取 */
export class QoderProvider extends ClaudeCompatibleProvider {
  readonly id = 'qoder' as const;
  readonly displayName = 'Qoder';
  readonly vendor = 'Qoder';
  readonly description = 'Qoder CLI（qoder / qodercli / qodercn），-p -o stream-json 输出';
  readonly binCandidates = ['qoder', 'qodercli', 'qodercn'];

  readonly capabilities: AgentCapabilities = {
    chat: true,
    terminal: true,
    resume: true,
    streaming: false,
    thinking: true,
    toolCalls: true,
    commandLog: true,
    modelSource: 'dynamic-cli',
    allowCustomModel: true,
    reasoningEffort: true,
    usage: { tokens: true, cost: false, credits: true, duration: true },
  };

  readonly permissions: AgentPermissionDefinition[] = [
    {
      id: 'default',
      label: 'default（默认）',
      risk: 'safe',
      description: '敏感操作需确认；headless 下被视为拒绝',
      args: ['--permission-mode', 'default'],
    },
    {
      id: 'accept_edits',
      label: 'accept_edits（自动接受编辑）',
      risk: 'medium',
      description: '工作目录内的安全编辑自动通过',
      args: ['--permission-mode', 'accept_edits'],
    },
    {
      id: 'auto',
      label: 'auto（自动判定）',
      risk: 'medium',
      description: '由智能体自行决定授权',
      args: ['--permission-mode', 'auto'],
    },
    {
      id: 'dont_ask',
      label: 'dont_ask（不询问）',
      risk: 'medium',
      description: '需要确认的操作直接拒绝，不弹询问',
      args: ['--permission-mode', 'dont_ask'],
    },
    {
      id: 'bypass_permissions',
      label: 'bypass_permissions / yolo（全放行）',
      risk: 'danger',
      description: '跳过全部审批，仅在隔离环境使用',
      args: ['--permission-mode', 'bypass_permissions'],
    },
  ];

  protected printArgs(): string[] {
    return ['-p', '-o', 'stream-json'];
  }

  protected modelArgs(model: string): string[] {
    return ['-m', model];
  }

  protected resumeArgs(sessionId: string): string[] {
    return ['-r', sessionId];
  }

  protected cwdArgs(cwd: string): string[] {
    return ['-w', cwd];
  }

  protected reasoningArgs(effort: string): string[] {
    return ['--reasoning-effort', effort];
  }

  parseVersion(stdout: string): string {
    return stdout.trim().split(/\s+/)[0] ?? '';
  }

  /** 动态模型清单：<bin> --list-models（白名单命令） */
  async listModels(ctx: OptionsContext): Promise<AgentModelList> {
    const res = await runProbeCommand(ctx.bin, ['--list-models'], {
      platform: ctx.platform,
      cwd: ctx.cwd,
      timeoutMs: 8000,
    });

    const items: AgentModelOption[] = [];
    const seen = new Set<string>();
    const push = (id: string, label?: string, description?: string) => {
      const key = id.trim();
      if (!key || seen.has(key)) return;
      seen.add(key);
      items.push({ id: key, label: label?.trim() || key, description });
    };

    if (res.ok) {
      const text = res.stdout.trim();
      try {
        const parsed = JSON.parse(text) as unknown;
        const list = Array.isArray(parsed)
          ? parsed
          : ((parsed as Record<string, unknown>)?.models as unknown[]) ?? [];
        for (const raw of list) {
          if (typeof raw === 'string') push(raw);
          else if (raw && typeof raw === 'object') {
            const rec = raw as Record<string, unknown>;
            const id = (rec.id ?? rec.model ?? rec.name) as string | undefined;
            if (id) push(id, (rec.displayName ?? rec.name) as string | undefined, rec.description as string | undefined);
          }
        }
      } catch {
        // 非 JSON：按行解析，去掉列表符号与说明文字
        for (const line of text.split(/\r?\n/)) {
          const cleaned = line.replace(/^[\s*\-•·>\d.]+/, '').trim();
          if (!cleaned) continue;
          const id = cleaned.split(/[\s(（:：]/)[0];
          if (id) push(id, cleaned);
        }
      }
    }

    return {
      source: items.length ? 'dynamic-cli' : 'none',
      items: [{ id: '', label: '跟随 CLI 默认', isDefault: true }, ...items],
      allowCustom: true,
      fetchedAt: Date.now(),
      note: items.length
        ? '来自 qoder --list-models'
        : `未能获取模型列表${res.ok ? '' : `：${res.error ?? '命令失败'}`}，可手动输入`,
    };
  }

  /** qoder 的计费单位是 credits；token 可能全 0，不能当真实值 */
  protected mapUsage(j: Json): AgentUsage {
    const usage = super.mapUsage(j);
    const credits = num(j.total_credits);
    const modelUsageRaw = obj(j.modelUsage);
    if (modelUsageRaw) {
      for (const [key, value] of Object.entries(modelUsageRaw)) {
        const entry = usage.modelUsage?.[key];
        const m = value as Record<string, unknown>;
        if (entry && entry.credits === undefined) entry.credits = num(m.credits);
      }
    }
    const zeroTokens =
      (usage.inputTokens ?? 0) === 0 && (usage.outputTokens ?? 0) === 0;
    return {
      ...usage,
      credits,
      costBasis: undefined,
      inputTokens: zeroTokens ? undefined : usage.inputTokens,
      outputTokens: zeroTokens ? undefined : usage.outputTokens,
      source: zeroTokens ? 'partial' : usage.source,
    };
  }
}

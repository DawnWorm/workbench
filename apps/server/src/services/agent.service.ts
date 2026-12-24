import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  AgentAvailability,
  AgentChatMode,
  AgentId,
  AgentImageInput,
  AgentOptionsPayload,
  AgentTurnRequest,
} from '@workbench/shared';
import { AGENT_IDS } from '@workbench/shared';
import { AppError, ValidationError } from '../errors.js';
import type { Store } from '../store/store.js';
import type { AgentDetector } from '../agents/detector.js';
import type { AgentOptionsService } from '../agents/options.js';
import type { SessionManager } from '../agents/session/session.manager.js';
import type { ChatSession } from '../agents/session/chat.session.js';
import { DEFAULT_AGENT_ORDER, getProvider } from '../agents/registry.js';
import { buildUsageRow } from '../agents/usage/usage.record.js';
import type { AgentSettings } from '@workbench/shared';
import type { AgentSessionHistoryService } from './agent-session.service.js';

/** 生效智能体：显式选择 > 第一个可用 */
export interface ActiveAgent {
  availability: AgentAvailability;
  mode: AgentChatMode;
}

/**
 * 单轮时长优先级解析：设置页（分钟，>0 生效）> 服务端默认（env / 代码默认）。
 * 集中在一处便于测试，会话层只消费结果。
 */
export function resolveTurnTimeoutMs(
  turnTimeoutMin: number | undefined,
  defaultMs: number,
): number {
  const minutes = turnTimeoutMin ?? 0;
  return minutes > 0 ? minutes * 60_000 : defaultMs;
}

/**
 * 智能体业务层：探测结果、生效智能体、默认模型/权限、发起一轮会话。
 * 不含任何具体智能体分支（全部通过 AgentProvider 接口）。
 */
export class AgentService {
  constructor(
    private readonly store: Store,
    private readonly detector: AgentDetector,
    private readonly options: AgentOptionsService,
    private readonly sessions: SessionManager,
    private readonly history: AgentSessionHistoryService,
    /** 单轮默认时长（毫秒），来自 AppConfig.agentTurnTimeoutMs */
    private readonly agentTurnTimeoutMs: number,
  ) {}

  async listAgents(opts: { refresh?: boolean } = {}): Promise<AgentAvailability[]> {
    if (opts.refresh) {
      this.detector.invalidate();
      this.options.invalidate();
    }
    return this.detector.list({ refresh: opts.refresh });
  }

  async getOptions(
    id: string,
    opts: { refresh?: boolean; cwd?: string } = {},
  ): Promise<AgentOptionsPayload> {
    if (!AGENT_IDS.includes(id as AgentId)) {
      throw new ValidationError(`未知智能体: ${id}`);
    }
    return this.options.get(id, opts);
  }

  getAgentSettings(): AgentSettings {
    const settings = this.store.getSettings();
    return {
      activeId: settings.agent?.activeId ?? null,
      mode: settings.agent?.mode ?? 'chat',
      defaultCwd: settings.agent?.defaultCwd,
      perAgent: settings.agent?.perAgent ?? {},
      turnTimeoutMin: settings.agent?.turnTimeoutMin,
    };
  }

  /** 生效智能体：设置里显式选中的可用则用它，否则按回落顺序取第一个可用的 */
  async resolveActive(): Promise<ActiveAgent | undefined> {
    const settings = this.getAgentSettings();
    const tried = new Set<string>();

    if (settings.activeId) {
      tried.add(settings.activeId);
      const availability = await this.detector.get(settings.activeId).catch(() => undefined);
      if (availability?.available) {
        return { availability, mode: settings.mode };
      }
    }

    for (const id of DEFAULT_AGENT_ORDER) {
      if (tried.has(id)) continue;
      const availability = await this.detector.get(id).catch(() => undefined);
      if (availability?.available) {
        return { availability, mode: settings.mode };
      }
    }
    return undefined;
  }

  /**
   * 发起一轮聊天：解析生效智能体 → 合并默认模型/权限 → 生成 spawn 规格 → 建会话。
   * 会话未启动（由调用方挂好监听后再 start），避免丢事件。
   */
  async startTurn(
    req: AgentTurnRequest,
  ): Promise<{
    session: ChatSession;
    agentId: AgentId;
    availability: AgentAvailability;
    appSessionId: string;
    turn: number;
  }> {
    const settings = this.getAgentSettings();

    let availability: AgentAvailability | undefined;
    if (req.agentId) {
      availability = await this.detector.get(req.agentId);
      if (!availability.available) {
        throw new AppError(
          'AGENT_UNAVAILABLE',
          `智能体「${availability.displayName}」当前不可用：${availability.reason ?? '未知原因'}`,
          400,
        );
      }
    } else {
      const active = await this.resolveActive();
      if (!active) {
        throw new AppError(
          'AGENT_UNAVAILABLE',
          '当前没有可用的智能体，请先在「设置 → 智能体设置」安装或选择一个',
          400,
        );
      }
      availability = active.availability;
    }

    const provider = getProvider(availability.id);
    if (!provider) throw new AppError('AGENT_UNAVAILABLE', `未注册的智能体: ${availability.id}`, 400);

    const resolved = await this.detector.resolve(provider.id);
    if (!resolved) {
      throw new AppError('AGENT_UNAVAILABLE', `无法定位 ${availability.displayName} 的可执行文件`, 400);
    }

    const perAgent = settings.perAgent?.[provider.id] ?? {};
    const model = this.normalizeModel(req.model ?? perAgent.model);
    const permissionMode =
      req.permissionMode ?? perAgent.permissionMode ?? provider.permissions[0]?.id ?? undefined;
    const reasoningEffort = req.reasoningEffort ?? perAgent.reasoningEffort;
    const cwd = this.normalizeCwd(req.cwd ?? perAgent.cwd ?? settings.defaultCwd);

    // 会话历史：确保索引行存在；续会话时从索引行补 CLI 侧会话 id（跨页面刷新也能续）
    const ensured = this.history.ensureSession({
      appSessionId: req.appSessionId,
      agentId: provider.id,
      prompt: req.prompt,
      cwd,
      model,
      permissionMode,
    });
    const resumeSessionId = req.resumeSessionId ?? ensured.cliSessionId;

    // 上一轮被暂停/中断且 CLI 未上报会话 id 时无从 --resume：
    // 把已落盘的历史压成一段续接上下文拼进 prompt，避免「暂停后再发消息」丢失前文。
    const contextReplay =
      !resumeSessionId && ensured.turn > 1
        ? this.buildContextReplay(ensured.appSessionId)
        : undefined;
    const basePrompt = contextReplay ? `${contextReplay}\n\n[当前问题]\n${req.prompt}` : req.prompt;

    // 粘贴图片：落临时文件，并把路径附到 prompt 末尾交给 CLI（claude 可用 Read 查看本地图片）
    const imagePaths = this.persistImages(req.images);
    const promptForCli = imagePaths.length
      ? `${basePrompt}\n\n[用户随消息附带了 ${imagePaths.length} 张图片，已保存到以下本地路径，请用 Read 工具查看]\n${imagePaths
          .map((p) => `- ${p}`)
          .join('\n')}`
      : basePrompt;

    const spec = provider.buildChatSpawn(
      { ...req, prompt: promptForCli, model, permissionMode, reasoningEffort, cwd, resumeSessionId },
      {
        bin: resolved.bin,
        version: resolved.version,
        platform: resolved.platform,
        settings: { ...perAgent, cwd },
      },
    );

    const session = this.sessions.create({
      agentId: provider.id,
      provider,
      spec,
      model,
      permissionMode,
      cwd,
      maxDurationMs: resolveTurnTimeoutMs(settings.turnTimeoutMin, this.agentTurnTimeoutMs),
    });

    // 用户消息立即落盘（不依赖 CLI 回显），保证历史重放首条就是提问
    const userText = imagePaths.length
      ? `${req.prompt}\n[图片 ${imagePaths.length} 张]`
      : req.prompt;
    this.history.recordUserMessage(ensured.appSessionId, ensured.turn, userText);

    // 事件流缓冲落盘 + 轮结束刷新索引（失败不影响会话）
    this.history.attach(session, {
      appSessionId: ensured.appSessionId,
      turn: ensured.turn,
      agentId: provider.id,
      cwd,
    });

    // 每轮结束落一条用量（失败/取消也落，避免成功率失真）
    session.once('end', (payload) => {
      try {
        this.store.recordUsage(buildUsageRow(session, payload));
      } catch {
        // 统计失败不影响会话本身
      }
    });

    return {
      session,
      agentId: provider.id,
      availability,
      appSessionId: ensured.appSessionId,
      turn: ensured.turn,
    };
  }

  cancel(sessionId: string): boolean {
    return this.sessions.cancel(sessionId);
  }

  /**
   * 从会话库回放最近若干轮问答，压成续接上下文（仅在没有 CLI 会话 id 可续时使用）。
   * 单条与总条数都做截断，避免 prompt 过大。
   */
  private buildContextReplay(appSessionId: string): string | undefined {
    let rows;
    try {
      rows = this.history.messages(appSessionId, { limit: 40 });
    } catch {
      return undefined;
    }
    const clip = (text: string, max = 600): string => {
      const one = text.replace(/\s+/g, ' ').trim();
      return one.length > max ? `${one.slice(0, max)}…` : one;
    };
    const lines: string[] = [];
    for (const row of rows) {
      const event = row.event;
      if (event.type === 'user.message' && event.text?.trim()) {
        lines.push(`用户：${clip(event.text)}`);
      } else if (event.type === 'message.completed' && event.text?.trim()) {
        lines.push(`助手：${clip(event.text)}`);
      }
    }
    if (!lines.length) return undefined;
    return `[上下文续接] 以下是本会话此前的对话记录（仅供你理解上下文，无需复述）：\n${lines
      .slice(-12)
      .join('\n')}`;
  }

  /** 把粘贴的图片 data URL 写入临时文件，返回本地绝对路径（失败则跳过） */
  private persistImages(images?: AgentImageInput[]): string[] {
    if (!images?.length) return [];
    const dir = path.join(os.tmpdir(), 'workbench-images');
    try {
      fs.mkdirSync(dir, { recursive: true });
    } catch {
      return [];
    }
    const paths: string[] = [];
    for (const img of images.slice(0, 8)) {
      const match = /^data:([^;]+);base64,(.*)$/s.exec(img.dataUrl);
      if (!match) continue;
      const ext = (match[1].split('/')[1] ?? 'png').replace(/[^a-z0-9]/gi, '') || 'png';
      const file = path.join(
        dir,
        `${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${ext}`,
      );
      try {
        fs.writeFileSync(file, Buffer.from(match[2], 'base64'));
        paths.push(file);
      } catch {
        /* 单张写入失败不影响发送 */
      }
    }
    return paths;
  }

  private normalizeModel(model: string | undefined): string | undefined {
    const trimmed = model?.trim();
    return trimmed ? trimmed : undefined;
  }

  /** cwd 必须是存在的绝对路径，否则忽略（不抛错，避免聊天发不出去） */
  private normalizeCwd(cwd: string | undefined): string | undefined {
    if (!cwd) return undefined;
    const abs = path.resolve(cwd);
    try {
      return fs.statSync(abs).isDirectory() ? abs : undefined;
    } catch {
      return undefined;
    }
  }
}

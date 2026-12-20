import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  AgentId,
  SkillSyncConflict,
  SkillSyncItem,
  SkillSyncResult,
  SkillSyncScope,
} from '@workbench/shared';
import { AGENT_IDS } from '@workbench/shared';
import { SKILL_DIR_MAP } from '../config.js';
import { AppError, ValidationError } from '../errors.js';

/** registry 中的单个技能条目 */
interface RegistrySkill {
  name: string;
  version: string;
  description?: string;
  entry: string;
  requires?: string[];
}

interface Registry {
  version?: string;
  skills: RegistrySkill[];
}

export interface SkillSyncRequest {
  agentId: AgentId;
  scope: SkillSyncScope;
  /** 覆盖项目根（缺省用服务端推导的工作台根） */
  projectRoot?: string;
  /** 允许覆盖的冲突技能名 */
  overwrite?: string[];
  /** 冲突另存：技能名 → 新目录名 */
  saveAs?: Record<string, string>;
}

export interface SkillSyncDeps {
  /** 技能源目录（workbench-skills） */
  sourceDir: string;
  /** 项目根（项目级同步落点） */
  projectRoot: string;
  /** 用户主目录（缺省 os.homedir()，测试可注入） */
  homeDir?: string;
}

/** 每个技能目录内的同步清单，供下次同步比对版本 */
const MANIFEST = '.wb-skill.json';

/**
 * 技能同步：把 workbench-skills 源目录按 CLI 映射表同步到目标技能目录。
 * 幂等（不存在复制 / 版本相同跳过 / 版本不同产生冲突），覆盖前备份旧目录。
 */
export class SkillSyncService {
  constructor(private readonly deps: SkillSyncDeps) {}

  sync(req: SkillSyncRequest): SkillSyncResult {
    if (!AGENT_IDS.includes(req.agentId)) {
      throw new ValidationError(`未知智能体: ${String(req.agentId)}`);
    }
    if (!['project', 'user', 'both'].includes(req.scope)) {
      throw new ValidationError('技能同步层级无效（只能是 project / user / both）');
    }

    const registry = this.readRegistry();
    const items: SkillSyncItem[] = [];
    const conflicts: SkillSyncConflict[] = [];
    const homeDir = this.deps.homeDir ?? os.homedir();
    const mapping = SKILL_DIR_MAP[req.agentId];
    const projectRoot = req.projectRoot ? path.resolve(req.projectRoot) : this.deps.projectRoot;

    // 不支持的 CLI：映射表缺失，或未检测到安装目录（不写任何文件）
    const unsupportedReason = !mapping
      ? `该 CLI 未配置技能目录映射（${req.agentId}）`
      : !fs.existsSync(path.join(homeDir, mapping.probe))
        ? `未检测到 ${req.agentId} 安装目录（~/${mapping.probe}），跳过同步`
        : null;
    if (unsupportedReason) {
      for (const skill of registry.skills) {
        items.push({
          name: skill.name,
          version: skill.version,
          action: 'unsupported',
          message: unsupportedReason,
        });
      }
      return this.buildResult(req, [], items, conflicts);
    }

    const roots: string[] = [];
    if (req.scope === 'project' || req.scope === 'both') {
      roots.push(path.join(projectRoot, mapping!.project));
    }
    if (req.scope === 'user' || req.scope === 'both') {
      roots.push(path.join(homeDir, mapping!.user));
    }

    const overwrite = new Set(req.overwrite ?? []);
    const saveAs = req.saveAs ?? {};

    for (const root of roots) {
      for (const skill of registry.skills) {
        const missing = this.validateSourceSkill(skill);
        if (missing.length) {
          items.push({
            name: skill.name,
            version: skill.version,
            action: 'error',
            targetPath: root,
            message: `源文件缺失：${missing.join('、')}`,
          });
          continue;
        }
        this.ensureShared(root);

        const targetDir = path.join(root, skill.name);
        if (!fs.existsSync(targetDir)) {
          this.copySkill(skill, targetDir);
          items.push({ name: skill.name, version: skill.version, action: 'created', targetPath: targetDir });
          continue;
        }

        const targetVersion = this.readTargetVersion(targetDir) ?? '';
        if (targetVersion === skill.version) {
          items.push({ name: skill.name, version: skill.version, action: 'skipped', targetPath: targetDir });
          continue;
        }

        if (overwrite.has(skill.name)) {
          const backup = this.backupDir(root, targetDir, skill.name, targetVersion || 'unknown');
          this.copySkill(skill, targetDir);
          items.push({
            name: skill.name,
            version: skill.version,
            action: 'updated',
            targetPath: targetDir,
            message: `已备份旧版本到 ${backup}`,
          });
          continue;
        }

        const alias = saveAs[skill.name];
        if (alias) {
          const aliasDir = path.join(root, alias);
          if (fs.existsSync(aliasDir)) {
            items.push({
              name: skill.name,
              version: skill.version,
              action: 'error',
              targetPath: aliasDir,
              message: `另存目录已存在：${aliasDir}`,
            });
          } else {
            this.copySkill(skill, aliasDir);
            items.push({
              name: skill.name,
              version: skill.version,
              action: 'created',
              targetPath: aliasDir,
              message: `冲突另存为 ${alias}`,
            });
          }
          continue;
        }

        conflicts.push({
          name: skill.name,
          sourceVersion: skill.version,
          targetVersion: targetVersion || 'unknown',
          targetPath: targetDir,
        });
        items.push({
          name: skill.name,
          version: skill.version,
          action: 'conflict',
          targetPath: targetDir,
          message: `目标版本 ${targetVersion || 'unknown'} 与源版本 ${skill.version} 不同`,
        });
      }
    }

    return this.buildResult(req, roots, items, conflicts);
  }

  private buildResult(
    req: SkillSyncRequest,
    targetDirs: string[],
    items: SkillSyncItem[],
    conflicts: SkillSyncConflict[],
  ): SkillSyncResult {
    return {
      agentId: req.agentId,
      scope: req.scope,
      targetDirs,
      items,
      synced: items.filter((i) => i.action === 'created' || i.action === 'updated').length,
      skipped: items.filter((i) => i.action === 'skipped' || i.action === 'unsupported').length,
      conflicts,
      errors: items
        .filter((i) => i.action === 'error')
        .map((i) => ({ name: i.name, message: i.message ?? '未知错误' })),
    };
  }

  private readRegistry(): Registry {
    const file = path.join(this.deps.sourceDir, '_registry.json');
    let raw: string;
    try {
      raw = fs.readFileSync(file, 'utf8');
    } catch {
      throw new AppError('SKILL_REGISTRY_MISSING', `技能清单不存在：${file}`, 500);
    }
    let parsed: Registry;
    try {
      parsed = JSON.parse(raw) as Registry;
    } catch {
      throw new AppError('SKILL_REGISTRY_INVALID', `技能清单不是合法 JSON：${file}`, 500);
    }
    if (!Array.isArray(parsed.skills) || parsed.skills.length === 0) {
      throw new AppError('SKILL_REGISTRY_INVALID', '技能清单缺少 skills 数组', 500);
    }
    return parsed;
  }

  /** 校验 entry（相对技能目录）/ requires（相对源目录）是否存在，返回缺失文件 */
  private validateSourceSkill(skill: RegistrySkill): string[] {
    const missing: string[] = [];
    if (!skill.entry || !fs.existsSync(path.join(this.deps.sourceDir, skill.name, skill.entry))) {
      missing.push(`${skill.name}/${skill.entry || '(空路径)'}`);
    }
    for (const rel of skill.requires ?? []) {
      if (!rel || !fs.existsSync(path.join(this.deps.sourceDir, rel))) {
        missing.push(rel || '(空路径)');
      }
    }
    return missing;
  }

  /** 共享脚本：目标根下不存在时复制一次（已存在不覆盖，避免静默改动） */
  private ensureShared(root: string): void {
    const src = path.join(this.deps.sourceDir, '_shared');
    const dest = path.join(root, '_shared');
    if (!fs.existsSync(src) || fs.existsSync(dest)) return;
    this.copyDir(src, dest);
  }

  private copySkill(skill: RegistrySkill, targetDir: string): void {
    this.copyDir(path.join(this.deps.sourceDir, skill.name), targetDir);
    fs.writeFileSync(
      path.join(targetDir, MANIFEST),
      JSON.stringify({ name: skill.name, version: skill.version, syncedAt: Date.now() }, null, 2),
    );
  }

  private copyDir(src: string, dest: string): void {
    fs.mkdirSync(dest, { recursive: true });
    for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
      if (entry.name === '__pycache__') continue;
      const from = path.join(src, entry.name);
      const to = path.join(dest, entry.name);
      if (entry.isDirectory()) this.copyDir(from, to);
      else if (entry.isFile()) fs.copyFileSync(from, to);
    }
  }

  /** 读取目标技能版本：优先同步清单，其次 SKILL.md frontmatter 的 version */
  private readTargetVersion(dir: string): string | undefined {
    try {
      const manifest = JSON.parse(fs.readFileSync(path.join(dir, MANIFEST), 'utf8')) as { version?: string };
      if (typeof manifest.version === 'string' && manifest.version) return manifest.version;
    } catch {
      /* 无清单时回退 SKILL.md */
    }
    try {
      const text = fs.readFileSync(path.join(dir, 'SKILL.md'), 'utf8');
      const block = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
      if (block) {
        for (const line of block[1].split(/\r?\n/)) {
          const match = /^version\s*:\s*(.+)$/.exec(line.trim());
          if (match) return match[1].trim().replace(/^["']|["']$/g, '');
        }
      }
    } catch {
      /* 目标目录没有 SKILL.md：版本视为 unknown */
    }
    return undefined;
  }

  /** 覆盖前备份旧目录到 <root>/.wb-skill-backup/<name>-<version>-<时间戳>/ */
  private backupDir(root: string, dir: string, name: string, version: string): string {
    const backupRoot = path.join(root, '.wb-skill-backup');
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const dest = path.join(backupRoot, `${name}-${version}-${stamp}`);
    fs.mkdirSync(backupRoot, { recursive: true });
    fs.renameSync(dir, dest);
    return dest;
  }
}

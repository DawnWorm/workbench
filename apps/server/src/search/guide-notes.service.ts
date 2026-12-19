import { v4 as uuid } from 'uuid';
import type { NoteFileService } from '../services/note.file.service.js';
import type { NoteMeta, Store } from '../store/store.js';

/**
 * 内置攻略笔记（§10.5）：在「workbench 环境准备」笔记本中按平台幂等创建 OCR / PDF 安装攻略。
 * 只创建当前平台需要的攻略；其它平台的历史内置笔记会被清理，避免随包堆积、被用户误删。
 * 不覆盖用户改动；正文为普通可执行笔记（复用 wb-exec 条件块）。
 */

const NOTEBOOK_KEY = 'env-setup';
const NOTEBOOK_NAME = 'workbench环境准备';

/** 攻略所属平台；只在对应平台随包创建 */
type GuidePlatform = 'win' | 'mac' | 'linux';

interface GuideDef {
  key: string;
  platform: GuidePlatform;
  title: string;
  description: string;
  body: string;
}

const line = (...parts: string[]): string => parts.join('\n');

const GUIDES: GuideDef[] = [
  {
    key: 'ocr.linux-tesseract',
    platform: 'linux',
    title: '安装 Tesseract OCR（Linux）',
    description: '扫描版 PDF 与图片文字识别依赖本机 tesseract 中文语言包与 pdftoppm。',
    body: line(
      '# 安装 Tesseract OCR（Linux）',
      '',
      '扫描版 PDF 与图片文字识别依赖本机的 `tesseract` 中文语言包 `chi_sim` 与 `pdftoppm`。',
      '未安装不影响基础检索与文件名搜索，只是扫描件暂时搜不到正文。执行需要 sudo 权限与网络。',
      '',
      '<!-- wb-exec id=linux-ocr condition=platform:linux lang=shell -->',
      '```shell',
      'if command -v apt-get >/dev/null 2>&1; then',
      '  sudo apt-get update && sudo apt-get install -y tesseract-ocr tesseract-ocr-chi-sim poppler-utils',
      'elif command -v dnf >/dev/null 2>&1; then',
      '  sudo dnf install -y tesseract tesseract-langpack-chi_sim poppler-utils',
      'elif command -v pacman >/dev/null 2>&1; then',
      '  sudo pacman -S --noconfirm tesseract tesseract-data-chi_sim poppler',
      'fi',
      '```',
      '',
      '安装完成后回到「设置 → 查找与索引」点击「重新检测」。',
    ),
  },
  {
    key: 'ocr.linux-pdftoppm',
    platform: 'linux',
    title: '安装 PDF 渲染工具（Linux）',
    description: 'OCR 前需要把 PDF 页面渲染为图片，依赖 poppler-utils 提供的 pdftoppm。',
    body: line(
      '# 安装 PDF 渲染工具（Linux）',
      '',
      'OCR 前需要把 PDF 页面渲染为图片，依赖 `poppler-utils` 提供的 `pdftoppm`。',
      '',
      '<!-- wb-exec id=linux-pdftoppm condition=platform:linux lang=shell -->',
      '```shell',
      'if command -v apt-get >/dev/null 2>&1; then',
      '  sudo apt-get install -y poppler-utils',
      'elif command -v dnf >/dev/null 2>&1; then',
      '  sudo dnf install -y poppler-utils',
      'elif command -v pacman >/dev/null 2>&1; then',
      '  sudo pacman -S --noconfirm poppler',
      'fi',
      '```',
      '',
      '安装完成后回到「设置 → 查找与索引」点击「重新检测」。',
    ),
  },
  {
    key: 'ocr.win-zh',
    platform: 'win',
    title: '安装中文 OCR 语言包（Windows）',
    description: 'Windows OCR 需要系统已安装中文识别语言包。',
    body: line(
      '# 安装中文 OCR 语言包（Windows）',
      '',
      'Windows OCR 依赖系统语言包中的「光学字符识别」能力。',
      '也可以打开：设置 → 时间和语言 → 语言和区域 → 中文 → 勾选「光学字符识别」。',
      '',
      '<!-- wb-exec id=win-ocr condition=platform:win lang=shell -->',
      '```powershell',
      'Add-WindowsCapability -Online -Name Language.OCR~~~zh-CN~0.0.1.0',
      '```',
      '',
      '需要管理员权限与联网。安装完成后回到「设置 → 查找与索引」点击「重新检测」。',
    ),
  },
  {
    key: 'ocr.mac-version',
    platform: 'mac',
    title: '启用 Vision OCR（macOS）',
    description: 'macOS 的 Vision 文字识别需要 macOS 11 及以上。',
    body: line(
      '# 启用 Vision OCR（macOS）',
      '',
      'macOS 使用系统内置的 Vision 文字识别能力，无需额外安装。',
      '中文识别建议 macOS 11 及以上，macOS 13 及以上准确度更好。',
      '',
      '升级方式：系统设置 → 通用 → 软件更新。',
      '',
      '> 本条仅作说明，不提供自动执行命令。',
    ),
  },
];

export class GuideNoteService {
  constructor(
    private readonly deps: {
      store: Store;
      files: NoteFileService;
      platform: GuidePlatform;
    },
  ) {}

  /** 幂等种子：只创建当前平台的攻略；清理其它平台的历史内置笔记，不覆盖用户改动 */
  ensure(): void {
    const notebook = this.ensureNotebook();
    for (const guide of GUIDES) {
      if (guide.platform !== this.deps.platform) {
        this.removeBuiltin(guide.key);
        continue;
      }
      if (this.deps.store.findNoteByBuiltinKey(guide.key)) continue;
      const id = uuid();
      const now = Date.now();
      const file = this.deps.files.fileOf(guide.title, id);
      this.deps.files.write(file, guide.body);
      const meta: NoteMeta = {
        id,
        name: guide.title,
        description: guide.description,
        file,
        favorite: false,
        pinned: false,
        notebookId: notebook?.id,
        sortOrder: 0,
        createdAt: now,
        updatedAt: now,
        executable: true,
      };
      this.deps.store.createBuiltinNote(meta, guide.key);
    }
  }

  /** 删除某内置键下的全部笔记（含正文文件），仅用于清理其它平台的历史种子 */
  private removeBuiltin(key: string): void {
    for (const note of this.deps.store.listNotesByBuiltinKey(key)) {
      this.deps.files.remove(note.file);
      this.deps.store.deleteNote(note.id);
    }
  }

  private ensureNotebook(): { id: string } | undefined {
    const builtin = this.deps.store.findNotebookByBuiltinKey(NOTEBOOK_KEY);
    if (builtin) {
      // 内置笔记本随版本更名（旧名「环境准备」→「workbench环境准备」）
      if (builtin.name !== NOTEBOOK_NAME) {
        this.deps.store.updateNotebook({ ...builtin, name: NOTEBOOK_NAME, updatedAt: Date.now() });
      }
      return builtin;
    }
    const sameName = this.deps.store.findNotebookByName(NOTEBOOK_NAME);
    if (sameName) return sameName;
    const now = Date.now();
    const notebook = {
      id: uuid(),
      name: NOTEBOOK_NAME,
      sortOrder: 0,
      createdAt: now,
      updatedAt: now,
    };
    this.deps.store.createBuiltinNotebook(notebook, NOTEBOOK_KEY);
    return notebook;
  }

  noteId(key: string): string | undefined {
    return this.deps.store.findNoteByBuiltinKey(key)?.id;
  }

  guideNoteIds(): Record<string, string> {
    const out: Record<string, string> = {};
    for (const guide of GUIDES) {
      const id = this.noteId(guide.key);
      if (id) out[guide.key] = id;
    }
    return out;
  }
}

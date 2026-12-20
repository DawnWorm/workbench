import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
} from 'react';
import { useI18n } from '../../i18n';
import { AutoGrowTextarea } from '../AutoGrowTextarea';
import { EnhancedMarkdown } from '../markdown/EnhancedMarkdown';
import { replaceEmbedFence } from '../markdown/embedParser';
import { IconExternal, IconSyncScroll } from '../Icons';
import {
  applyEditorAction,
  embedFence,
  insertEmbed as insertEmbedTool,
  type NoteEditorAction,
  type TextSelection,
} from './noteEditorTools';
import { stripExecComments } from './noteExecEditor';
import {
  renderedOffsetToSource,
  replaceBlock,
  splitBlocks,
  withDefinitions,
} from './noteBlocks';

const MODE_KEY = 'wb:note-editor-mode';
/** 边编辑边预览：源码与预览同步滚动开关（默认开启） */
const SYNC_KEY = 'wb:note-split-sync';

/** 正文编辑模式：分栏预览 / 纯源码 / 超级模式（源码 + 紧随其下的实时渲染） */
export type EditorMode = 'split' | 'source' | 'super';

const EDITOR_MODES: EditorMode[] = ['split', 'source', 'super'];

function loadMode(): EditorMode {
  const raw = localStorage.getItem(MODE_KEY);
  return raw === 'split' || raw === 'source' || raw === 'super' ? raw : 'split';
}

function saveMode(mode: EditorMode): void {
  localStorage.setItem(MODE_KEY, mode);
}

function loadSyncScroll(): boolean {
  const raw = localStorage.getItem(SYNC_KEY);
  return raw === null ? true : raw === '1';
}

/** 点击坐标 → 块内渲染文本偏移；拿不到（老浏览器 / 点在空白）返回 null */
function offsetFromPoint(root: HTMLElement, x: number, y: number): number | null {
  const doc = document as Document & {
    caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null;
    caretRangeFromPoint?: (x: number, y: number) => Range | null;
  };
  let node: Node | null = null;
  let offset = 0;
  const pos = doc.caretPositionFromPoint?.(x, y);
  if (pos) {
    node = pos.offsetNode;
    offset = pos.offset;
  } else {
    const range = doc.caretRangeFromPoint?.(x, y);
    if (range) {
      node = range.startContainer;
      offset = range.startOffset;
    }
  }
  if (!node || !root.contains(node)) return null;

  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let acc = 0;
  if (node.nodeType === Node.ELEMENT_NODE) {
    while (walker.nextNode()) {
      const text = walker.currentNode as Text;
      if (node.contains(text)) return acc;
      acc += text.data.length;
    }
    return acc;
  }
  while (walker.nextNode()) {
    const text = walker.currentNode as Text;
    if (text === node) return acc + Math.min(offset, text.data.length);
    acc += text.data.length;
  }
  return acc;
}

/** 超级模式块内就地编辑态 */
export interface MarkdownBlockEdit {
  index: number;
  draft: string;
  caret: number;
  minHeight: number;
}

/** 供父组件调用：保存 / 执行单元 / 外部资源插入等 */
export interface MarkdownBodyEditorHandle {
  /** 合并正在编辑的块后的真实正文（保存 / 脏检查 / 执行单元解析用） */
  mergeBody(): string;
  /** 插入文本（源码 / 分栏按光标；超级模式追加为新块） */
  insertText(text: string): void;
  /** 插入工具 / 流水线嵌入（源码 / 分栏按光标；超级模式追加为新块） */
  insertEmbed(kind: 'tool' | 'pipeline', id: string, name: string): void;
  /** 当前插入偏移（执行单元插入用；超级模式取块内光标） */
  insertionOffset(): number;
  /** 以新的正文替换（父组件算好执行单元后的正文；会清空块编辑） */
  applyBody(next: string): void;
  /** 聚焦编辑器 */
  focus(): void;
}

export interface MarkdownBodyEditorProps {
  /** 初始正文（仅首次挂载使用；切换文档请用 key 重挂载） */
  initialBody: string;
  /** 有效正文变化回调（含超级模式在编辑中的块），用于父组件镜像做脏检查 / 解析 */
  onBodyChange?: (body: string) => void;
  /** Markdown 内相对引用解析 */
  resolveUrl: (ref: string) => string;
  /** 只读：禁用编辑与工具栏 */
  readOnly?: boolean;
  /** 工具栏尾部追加内容（图片上传 / 插入工具流水线 / 执行块等父级扩展） */
  toolbarExtra?: ReactNode;
  /** 模式栏下方、正文上方的插槽（如可执行笔记执行条） */
  beforeContent?: ReactNode;
  /** 是否允许就地编辑嵌入卡片 */
  editableEmbeds?: boolean;
  /** 分栏预览为空时的提示 */
  emptyHint?: string;
  /** 正文占位符 */
  bodyPlaceholder?: string;
}

/**
 * 通用 Markdown 正文编辑器：三种正文模式（分栏 / 源码 / 超级）+ 快捷工具栏 + 预览。
 * 由 `NoteEditorView` 与外部工作区 `ExternalNotesView` 共用；名称 / 描述 / 颜色等写库字段
 * 与图片上传、插入工具流水线等能力由父组件通过插槽注入。
 */
export const MarkdownBodyEditor = forwardRef<MarkdownBodyEditorHandle, MarkdownBodyEditorProps>(
  function MarkdownBodyEditor(props, ref) {
    const {
      initialBody,
      onBodyChange,
      resolveUrl,
      readOnly = false,
      toolbarExtra,
      beforeContent,
      editableEmbeds = false,
      emptyHint,
      bodyPlaceholder,
    } = props;
    const { t } = useI18n();

    const [body, setBody] = useState(initialBody);
    const [mode, setMode] = useState<EditorMode>(loadMode);
    const [blockEdit, setBlockEdit] = useState<MarkdownBlockEdit | null>(null);
    const bodyRef = useRef<HTMLTextAreaElement | null>(null);
    const cursorRef = useRef<TextSelection>({ start: 0, end: 0 });
    const blockRef = useRef<HTMLTextAreaElement | null>(null);
    const previewRef = useRef<HTMLDivElement | null>(null);
    // 同步滚动：记录上次触发时间，避免两侧 scroll 事件互相驱动形成回环
    const syncLockRef = useRef(0);
    const [syncScroll, setSyncScroll] = useState<boolean>(loadSyncScroll);
    const blockDoc = useMemo(() => splitBlocks(body), [body]);

    /** 合并正在编辑的块，得到"当前真实正文"（保存 / 脏检查 / 预览 / 草稿共用） */
    const mergeEditing = (): string => {
      if (!blockEdit) return body;
      const block = blockDoc.blocks[blockEdit.index];
      if (block) return replaceBlock(body, block, blockEdit.draft);
      if (!blockEdit.draft.trim()) return body;
      const base = body.replace(/\s+$/, '');
      return base ? `${base}\n\n${blockEdit.draft}` : blockEdit.draft;
    };

    // 有效正文变化（含超级模式在编辑中的块）通知父组件
    useEffect(() => {
      onBodyChange?.(mergeEditing());
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [body, blockEdit]);

    /** 保存嵌入卡片本地内容：只改正文里的围栏，不回写原工具 / 流水线 */
    const updateEmbedContent = (language: string, raw: string, content: string | undefined) => {
      const base = mergeEditing();
      const next = replaceEmbedFence(base, language, raw, content);
      if (next === base) return;
      setBlockEdit(null);
      setBody(next);
    };

    const preview = useMemo(
      () => (
        <EnhancedMarkdown
          text={stripExecComments(body)}
          resolveUrl={resolveUrl}
          editableEmbeds={editableEmbeds}
          onUpdateEmbed={updateEmbedContent}
        />
      ),
      // eslint-disable-next-line react-hooks/exhaustive-deps
      [body, blockEdit, resolveUrl, editableEmbeds],
    );

    /** 提交当前块的编辑（失焦 / Esc / Ctrl+Enter / 保存前） */
    const commitBlock = () => {
      if (!blockEdit) return;
      const block = blockDoc.blocks[blockEdit.index];
      if (block) {
        const next = replaceBlock(body, block, blockEdit.draft);
        if (next !== body) setBody(next);
      } else if (blockEdit.draft.trim()) {
        const base = body.replace(/\s+$/, '');
        setBody(base ? `${base}\n\n${blockEdit.draft}` : blockEdit.draft);
      }
      setBlockEdit(null);
    };

    const switchMode = (next: EditorMode) => {
      if (blockEdit) commitBlock();
      setMode(next);
      saveMode(next);
    };

    /** 点击渲染块：进入就地编辑，并按点击位置近似定位光标 */
    const startEditBlock = (index: number, e: MouseEvent<HTMLDivElement>) => {
      if (readOnly) return;
      if (blockEdit) {
        commitBlock();
        return;
      }
      const block = blockDoc.blocks[index];
      if (!block) return;
      const root = e.currentTarget;
      const rendered = offsetFromPoint(root, e.clientX, e.clientY);
      const caret = rendered == null ? block.text.length : renderedOffsetToSource(block.text, rendered);
      setBlockEdit({ index, draft: block.text, caret, minHeight: root.offsetHeight });
    };

    /** 末尾追加新块并进入编辑 */
    const appendBlock = () => {
      if (readOnly || blockEdit) return;
      setBlockEdit({ index: blockDoc.blocks.length, draft: '', caret: 0, minHeight: 0 });
    };

    /** 作为独立块追加到正文末尾（超级模式下插入图片 / 工具 / 流水线） */
    const appendNewBlock = (text: string) => {
      const base = mergeEditing().replace(/\s+$/, '');
      setBlockEdit(null);
      setBody(base ? `${base}\n\n${text}` : text);
    };

    const insertAtCursor = (text: string) => {
      const { start, end } = cursorRef.current;
      const next = `${body.slice(0, start)}${text}${body.slice(end)}`;
      setBody(next);
      const pos = start + text.length;
      cursorRef.current = { start: pos, end: pos };
    };

    /** 当前插入位置：源码/分栏取光标；超级模式取当前块光标或正文末尾 */
    const insertionOffset = (): number => {
      if (mode === 'super') {
        if (!blockEdit) return body.length;
        const block = blockDoc.blocks[blockEdit.index];
        if (!block) return mergeEditing().length;
        return block.start + Math.min(blockEdit.caret, block.text.length);
      }
      return cursorRef.current.start;
    };

    // 进入块编辑后聚焦并恢复光标（只在切换块时执行，块内输入不打断）
    useEffect(() => {
      if (!blockEdit) return;
      const el = blockRef.current;
      if (!el) return;
      el.focus();
      const pos = Math.min(blockEdit.caret, el.value.length);
      el.setSelectionRange(pos, pos);
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [blockEdit?.index]);

    const onBlockKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
      if (!blockEdit) return;
      if (e.key === 'Escape' || (e.key === 'Enter' && (e.ctrlKey || e.metaKey))) {
        e.preventDefault();
        commitBlock();
        return;
      }
      if (e.key !== 'Tab') return;
      e.preventDefault();
      const el = e.currentTarget;
      const start = el.selectionStart ?? 0;
      const end = el.selectionEnd ?? 0;
      const draft = `${blockEdit.draft.slice(0, start)}  ${blockEdit.draft.slice(end)}`;
      setBlockEdit({ ...blockEdit, draft, caret: start + 2 });
      requestAnimationFrame(() => blockRef.current?.setSelectionRange(start + 2, start + 2));
    };

    /** 应用快捷工具栏动作，并恢复选区（超级模式作用于当前编辑块） */
    const runAction = (action: NoteEditorAction) => {
      if (readOnly) return;
      if (mode === 'super') {
        if (!blockEdit) return;
        const el = blockRef.current;
        const sel = el
          ? { start: el.selectionStart ?? 0, end: el.selectionEnd ?? 0 }
          : { start: blockEdit.caret, end: blockEdit.caret };
        const res = applyEditorAction(blockEdit.draft, sel, action);
        setBlockEdit({ ...blockEdit, draft: res.text, caret: res.selection.start });
        requestAnimationFrame(() => {
          const node = blockRef.current;
          if (!node) return;
          node.focus();
          node.setSelectionRange(res.selection.start, res.selection.end);
        });
        return;
      }
      const el = bodyRef.current;
      const sel = el ? { start: el.selectionStart ?? 0, end: el.selectionEnd ?? 0 } : cursorRef.current;
      const res = applyEditorAction(body, sel, action);
      setBody(res.text);
      cursorRef.current = res.selection;
      requestAnimationFrame(() => {
        const node = bodyRef.current;
        if (!node) return;
        node.focus();
        node.setSelectionRange(res.selection.start, res.selection.end);
      });
    };

    useImperativeHandle(
      ref,
      () => ({
        mergeBody: () => mergeEditing(),
        insertText: (text: string) => {
          if (readOnly) return;
          if (mode === 'super') appendNewBlock(text);
          else insertAtCursor(text);
        },
        insertEmbed: (kind: 'tool' | 'pipeline', id: string, name: string) => {
          if (readOnly) return;
          if (mode === 'super') {
            appendNewBlock(embedFence(kind, id, name));
            return;
          }
          const el = bodyRef.current;
          const sel = el ? { start: el.selectionStart ?? 0, end: el.selectionEnd ?? 0 } : cursorRef.current;
          const res = insertEmbedTool(body, sel, kind, id, name);
          setBody(res.text);
          cursorRef.current = res.selection;
          requestAnimationFrame(() => {
            const node = bodyRef.current;
            if (!node) return;
            node.focus();
            node.setSelectionRange(res.selection.start, res.selection.end);
          });
        },
        insertionOffset: () => insertionOffset(),
        applyBody: (next: string) => {
          setBlockEdit(null);
          setBody(next);
        },
        focus: () => {
          if (mode === 'super') blockRef.current?.focus();
          else bodyRef.current?.focus();
        },
      }),
      // eslint-disable-next-line react-hooks/exhaustive-deps
      [body, blockEdit, blockDoc, mode, readOnly],
    );

    const toggleSyncScroll = () => {
      setSyncScroll((v) => {
        const next = !v;
        localStorage.setItem(SYNC_KEY, next ? '1' : '0');
        return next;
      });
    };

    /** 按滚动比例把 from 的滚动位置映射到 to（源码 ↔ 预览近似对应） */
    const syncScrollFrom = (from: HTMLElement | null, to: HTMLElement | null) => {
      if (!from || !to) return;
      const fromMax = from.scrollHeight - from.clientHeight;
      const toMax = to.scrollHeight - to.clientHeight;
      if (fromMax <= 0 || toMax <= 0) return;
      const ratio = Math.min(1, Math.max(0, from.scrollTop / fromMax));
      to.scrollTop = ratio * toMax;
    };
    const handleSourceScroll = () => {
      if (!syncScroll || readOnly) return;
      const now = Date.now();
      if (now - syncLockRef.current < 90) return;
      syncLockRef.current = now;
      syncScrollFrom(bodyRef.current, previewRef.current);
    };
    const handlePreviewScroll = () => {
      if (!syncScroll) return;
      const now = Date.now();
      if (now - syncLockRef.current < 90) return;
      syncLockRef.current = now;
      syncScrollFrom(previewRef.current, bodyRef.current);
    };

    const renderBlockEditor = () =>
      blockEdit ? (
        <AutoGrowTextarea
          className="note-body-input super"
          textareaRef={blockRef}
          value={blockEdit.draft}
          minRows={1}
          maxHeight={4000}
          style={blockEdit.minHeight ? { minHeight: blockEdit.minHeight } : undefined}
          placeholder={bodyPlaceholder ?? t('notes.bodyPlaceholder')}
          onChange={(e) =>
            setBlockEdit({ ...blockEdit, draft: e.target.value, caret: e.target.selectionStart ?? 0 })
          }
          onSelect={(e) => setBlockEdit({ ...blockEdit, caret: e.currentTarget.selectionStart ?? 0 })}
          onBlur={commitBlock}
          onKeyDown={onBlockKeyDown}
        />
      ) : null;

    const bodyInput = (minRows: number, maxHeight: number, extraClass?: string) => (
      <AutoGrowTextarea
        className={extraClass ? `note-body-input ${extraClass}` : 'note-body-input'}
        textareaRef={bodyRef}
        value={body}
        readOnly={readOnly}
        minRows={minRows}
        maxHeight={maxHeight}
        placeholder={bodyPlaceholder ?? t('notes.bodyPlaceholder')}
        onChange={(e) => setBody(e.target.value)}
        onScroll={mode === 'split' ? handleSourceScroll : undefined}
        onSelect={(e) => {
          const el = e.currentTarget;
          cursorRef.current = { start: el.selectionStart ?? 0, end: el.selectionEnd ?? 0 };
        }}
        onKeyDown={(e) => {
          if (e.key !== 'Tab' || readOnly) return;
          e.preventDefault();
          const el = e.currentTarget;
          const start = el.selectionStart ?? 0;
          const end = el.selectionEnd ?? 0;
          const next = `${body.slice(0, start)}  ${body.slice(end)}`;
          setBody(next);
          cursorRef.current = { start: start + 2, end: start + 2 };
          requestAnimationFrame(() => {
            bodyRef.current?.setSelectionRange(start + 2, start + 2);
          });
        }}
      />
    );

    // 超级模式下未选中块时，格式化动作不可用；只读时全部禁用
    const actionProps = readOnly || (mode === 'super' && !blockEdit) ? { disabled: true } : {};

    return (
      <div className="form-section note-editor-body">
        {/* 模式切换 + 快捷工具栏：长笔记滚动时吸顶 */}
        <div className="note-editor-body-head">
          <div className="form-section-head">
            <div>
              <span className="form-section-title">{t('notes.fieldBody')}</span>
              <span className="form-section-hint">
                {mode === 'split' ? t('notes.modeHintSplit') : mode === 'source' ? t('notes.modeHintSource') : t('notes.modeHintSuper')}
              </span>
            </div>
            <div className="note-editor-head-tools">
              {mode === 'split' && (
                <button
                  type="button"
                  className={`note-sync-btn ${syncScroll ? 'active' : ''}`}
                  onClick={toggleSyncScroll}
                  title={t('notes.syncScroll')}
                  aria-label={t('notes.syncScroll')}
                  aria-pressed={syncScroll}
                >
                  <IconSyncScroll size={14} />
                </button>
              )}
              <div className="mode-switch" role="group" aria-label={t('notes.fieldBody')}>
                {EDITOR_MODES.map((item) => (
                  <button
                    key={item}
                    type="button"
                    className={`mode-btn ${mode === item ? 'active' : ''}`}
                    onClick={() => switchMode(item)}
                  >
                    {item === 'split' ? t('notes.modeSplit') : item === 'source' ? t('notes.modeSource') : t('notes.modeSuper')}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div
            className="note-md-toolbar"
            role="toolbar"
            aria-label={t('notes.fieldBody')}
            onMouseDown={(e) => {
              // 超级模式下点工具栏不应让编辑块失焦（否则会先提交再执行动作）
              if (mode === 'super' && blockEdit) e.preventDefault();
            }}
          >
            <div className="note-md-group">
              <button type="button" className="note-md-btn" title={t('notes.mdTool.h1')} {...actionProps} onClick={() => runAction('h1')}>H1</button>
              <button type="button" className="note-md-btn" title={t('notes.mdTool.h2')} {...actionProps} onClick={() => runAction('h2')}>H2</button>
              <button type="button" className="note-md-btn" title={t('notes.mdTool.h3')} {...actionProps} onClick={() => runAction('h3')}>H3</button>
            </div>
            <span className="note-md-sep" />
            <div className="note-md-group">
              <button type="button" className="note-md-btn bold" title={t('notes.mdTool.bold')} {...actionProps} onClick={() => runAction('bold')}>B</button>
              <button type="button" className="note-md-btn italic" title={t('notes.mdTool.italic')} {...actionProps} onClick={() => runAction('italic')}>I</button>
              <button type="button" className="note-md-btn strike" title={t('notes.mdTool.strike')} {...actionProps} onClick={() => runAction('strike')}>S</button>
              <button type="button" className="note-md-btn" title={t('notes.mdTool.code')} {...actionProps} onClick={() => runAction('code')}>{'</>'}</button>
            </div>
            <span className="note-md-sep" />
            <div className="note-md-group">
              <button type="button" className="note-md-btn" title={t('notes.mdTool.quote')} {...actionProps} onClick={() => runAction('quote')}>“”</button>
              <button type="button" className="note-md-btn" title={t('notes.mdTool.ul')} {...actionProps} onClick={() => runAction('ul')}>•</button>
              <button type="button" className="note-md-btn" title={t('notes.mdTool.ol')} {...actionProps} onClick={() => runAction('ol')}>1.</button>
              <button type="button" className="note-md-btn" title={t('notes.mdTool.task')} {...actionProps} onClick={() => runAction('task')}>[ ]</button>
            </div>
            <span className="note-md-sep" />
            <div className="note-md-group">
              <button type="button" className="note-md-btn" title={t('notes.mdTool.table')} {...actionProps} onClick={() => runAction('table')}>▦</button>
              <button type="button" className="note-md-btn" title={t('notes.mdTool.link')} {...actionProps} onClick={() => runAction('link')}><IconExternal size={14} /></button>
              <button type="button" className="note-md-btn" title={t('notes.mdTool.divider')} {...actionProps} onClick={() => runAction('divider')}>—</button>
              <button type="button" className="note-md-btn" title={t('notes.mdTool.codeblock')} {...actionProps} onClick={() => runAction('codeblock')}>{'{ }'}</button>
            </div>
            {toolbarExtra}
          </div>
        </div>

        {beforeContent}

        {mode === 'split' && (
          <div className="note-split">
            <div className="note-split-edit">{bodyInput(14, 560)}</div>
            <div className="note-split-preview" ref={previewRef} onScroll={handlePreviewScroll}>
              <div className="note-preview-title">{t('notes.previewPane')}</div>
              {body.trim() ? preview : <div className="field-hint">{emptyHint ?? t('notes.previewEmpty')}</div>}
            </div>
          </div>
        )}

        {mode === 'source' && bodyInput(18, 680, 'full')}

        {mode === 'super' && (
          <div className="note-super">
            {blockDoc.blocks.map((block, index) => (
              <div className="note-block" key={`${index}:${block.start}`}>
                {blockEdit?.index === index ? (
                  renderBlockEditor()
                ) : (
                  <div
                    className="note-block-render"
                    onClick={(e) => startEditBlock(index, e)}
                    title={t('notes.superEditHint')}
                  >
                    <EnhancedMarkdown
                      text={withDefinitions(stripExecComments(block.text), blockDoc.definitions)}
                      resolveUrl={resolveUrl}
                      editableEmbeds={editableEmbeds}
                      onUpdateEmbed={updateEmbedContent}
                    />
                  </div>
                )}
              </div>
            ))}
            {blockEdit && blockEdit.index >= blockDoc.blocks.length ? (
              <div className="note-block editing">{renderBlockEditor()}</div>
            ) : (
              <div className="note-block-tail" onClick={appendBlock} title={t('notes.superAppend')}>
                {blockDoc.blocks.length === 0 && <span>{t('notes.superEmpty')}</span>}
              </div>
            )}
          </div>
        )}
      </div>
    );
  },
);

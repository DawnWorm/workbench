import { useState } from 'react';
import type { NoteSearchHit, NoteSummary } from '@workbench/shared';
import { useI18n } from '../../i18n';
import {
  IconEdit,
  IconFile,
  IconMore,
  IconPin,
  IconPlay,
  IconStar,
  IconTrash,
} from '../Icons';
import { HighlightText } from './HighlightText';
import { matchRanges } from './noteMarkdown';
import { NoteColorDot } from './NoteColorDot';

export interface NoteItemProps {
  note: NoteSummary;
  /** 检索命中（含正文片段） */
  hit?: NoteSearchHit;
  /** 当前检索关键词：用于名称/描述命中高亮 */
  keyword?: string;
  /** 批量模式：传入 onSelect 即显示勾选框 */
  selected?: boolean;
  onSelect?: () => void;
  onTogglePin: () => void;
  onToggleFav: () => void;
  onEdit: () => void;
  onPreview: () => void;
  onDelete: () => void;
  /** 可执行笔记：打开预览并自动整篇执行 */
  onExec?: () => void;
  /** 当前笔记是否有执行中的会话（状态点） */
  executing?: boolean;
}

/** 卡片：操作入口折叠在「更多」下；批量模式显示勾选框 */
export function NoteCard(props: NoteItemProps) {
  const { note, hit, keyword, selected, onSelect, onTogglePin, onToggleFav, onEdit, onPreview, onDelete, onExec, executing } = props;
  const { t } = useI18n();
  const [menuOpen, setMenuOpen] = useState(false);
  const batchMode = Boolean(onSelect);
  const nameRanges =
    keyword && hit?.matchedFields.includes('name') ? matchRanges(note.name, keyword) : [];
  const descRanges =
    keyword && hit?.matchedFields.includes('description')
      ? matchRanges(note.description, keyword)
      : [];

  return (
    <div
      className={[
        'card',
        'note-card',
        note.color ? `note-color-${note.color}` : '',
        batchMode ? 'batch-selectable' : 'card-clickable',
        batchMode && selected ? 'batch-selected' : '',
      ]
        .filter(Boolean)
        .join(' ')}
      onClick={batchMode ? onSelect : onPreview}
    >
      {batchMode && (
        <input
          type="checkbox"
          className="batch-check"
          checked={Boolean(selected)}
          onChange={() => onSelect?.()}
          onClick={(e) => e.stopPropagation()}
          aria-label={note.name}
        />
      )}

      <div className={`card-tools ${menuOpen ? 'menu-open' : ''}`} onClick={(e) => e.stopPropagation()}>
        {note.executable && onExec && (
          <button
            className={`card-tool exec ${executing ? 'running' : ''}`}
            onClick={onExec}
            title={t('notes.exec.runAll')}
          >
            <IconPlay size={15} />
            {executing && <span className="exec-live-dot" aria-hidden="true" />}
          </button>
        )}
        <button
          className={`card-tool ${note.favorite ? 'active' : ''}`}
          onClick={onToggleFav}
          title={t('common.favorite')}
          aria-pressed={Boolean(note.favorite)}
        >
          <IconStar size={15} />
        </button>
        <div className="menu-anchor">
          <button
            className={`card-tool ${menuOpen ? 'active' : ''}`}
            onClick={() => setMenuOpen((v) => !v)}
            title={t('common.more')}
            aria-expanded={menuOpen}
          >
            <IconMore size={15} />
          </button>
          {menuOpen && (
            <>
              <div className="menu-backdrop" onClick={() => setMenuOpen(false)} />
              <div className="dropdown-menu">
                <button onClick={() => { setMenuOpen(false); onTogglePin(); }}>
                  <IconPin size={16} /> {note.pinned ? t('common.unpin') : t('common.pin')}
                </button>
                <button onClick={() => { setMenuOpen(false); onEdit(); }}>
                  <IconEdit size={16} /> {t('common.edit')}
                </button>
                <button onClick={() => { setMenuOpen(false); onPreview(); }}>
                  <IconFile size={16} /> {t('preview.action')}
                </button>
                <div className="dropdown-sep" />
                <button className="danger" onClick={() => { setMenuOpen(false); onDelete(); }}>
                  <IconTrash size={16} /> {t('common.delete')}
                </button>
              </div>
            </>
          )}
        </div>
      </div>

      <div className="card-header">
        <NoteColorDot color={note.color} />
        <span className="card-title">
          {nameRanges.length > 0 ? <HighlightText text={note.name} ranges={nameRanges} /> : note.name}
        </span>
        {note.pinned && <IconPin size={13} className="note-pin-icon" />}
      </div>
      {note.description && (
        <div className="card-desc">
          {descRanges.length > 0 ? (
            <HighlightText text={note.description} ranges={descRanges} />
          ) : (
            note.description
          )}
        </div>
      )}
      {hit?.snippet && (
        <div className="note-snippet">
          <HighlightText text={hit.snippet.text} ranges={hit.snippet.ranges} />
        </div>
      )}
    </div>
  );
}

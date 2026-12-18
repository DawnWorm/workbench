import type { NoteSearchHit, NoteSummary } from '@workbench/shared';
import { useI18n } from '../../i18n';
import { IconEdit, IconFile, IconPin, IconPlay, IconStar, IconTrash } from '../Icons';
import { HighlightText } from './HighlightText';
import { matchRanges } from './noteMarkdown';
import { NoteColorDot } from './NoteColorDot';

export interface NoteRowProps {
  note: NoteSummary;
  hit?: NoteSearchHit;
  /** 当前检索关键词：用于名称/描述命中高亮 */
  keyword?: string;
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

/** 列表行：四个动作平铺；批量模式行首显示勾选框 */
export function NoteRow(props: NoteRowProps) {
  const { note, hit, keyword, selected, onSelect, onTogglePin, onToggleFav, onEdit, onPreview, onDelete, onExec, executing } = props;
  const { t } = useI18n();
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
        'list-row',
        'note-row',
        batchMode ? 'batch-selectable' : 'list-clickable',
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
      <NoteColorDot color={note.color} />
      <div className="list-main">
        <div className="list-name">
          {nameRanges.length > 0 ? <HighlightText text={note.name} ranges={nameRanges} /> : note.name}
          {note.pinned && <IconPin size={13} className="note-pin-icon" />}
        </div>
        {note.description && (
          <div className="list-desc">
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
      <div className="list-actions" onClick={(e) => e.stopPropagation()}>
        <span className="list-tools">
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
          >
            <IconStar size={15} />
          </button>
          <button
            className={`card-tool pin ${note.pinned ? 'active' : ''}`}
            onClick={onTogglePin}
            title={note.pinned ? t('common.unpin') : t('common.pin')}
          >
            <IconPin size={15} />
          </button>
          <button className="card-tool" onClick={onEdit} title={t('common.edit')}>
            <IconEdit size={15} />
          </button>
          <button className="card-tool" onClick={onPreview} title={t('preview.action')}>
            <IconFile size={15} />
          </button>
          <button className="card-tool danger" onClick={onDelete} title={t('common.delete')}>
            <IconTrash size={15} />
          </button>
        </span>
      </div>
    </div>
  );
}

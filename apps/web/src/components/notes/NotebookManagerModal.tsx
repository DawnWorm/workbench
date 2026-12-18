import { useState } from 'react';
import type { NoteColorKey, Notebook } from '@workbench/shared';
import { useI18n } from '../../i18n';
import { notesApi } from '../../api/notes';
import { useDragReorder } from '../useDragReorder';
import type { Group } from '../grouping';
import { IconClose, IconGrip, IconTrash } from '../Icons';
import { NoteColorDot } from './NoteColorDot';
import { NoteColorPicker } from './NoteColorPicker';

/** 笔记本管理：增删改 + 颜色 + 拖拽排序；删除提示受影响笔记数 */
export function NotebookManagerModal({
  notebooks,
  noteCounts,
  onChanged,
  onClose,
}: {
  notebooks: Notebook[];
  noteCounts: Record<string, number>;
  onChanged: () => Promise<void> | void;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const [newName, setNewName] = useState('');
  const [newColor, setNewColor] = useState<NoteColorKey | undefined>(undefined);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingName, setEditingName] = useState('');
  const [error, setError] = useState<string | undefined>(undefined);

  const baseGroups: Group<Notebook>[] = notebooks.map((nb) => ({
    key: nb.id,
    label: nb.name,
    items: [nb],
  }));
  const { groups, groupProps } = useDragReorder<Notebook>({
    baseGroups,
    sortMode: true,
    submit: async (next) => {
      const order: Record<string, number> = {};
      next.forEach((g, i) => { order[g.key] = i; });
      await notesApi.reorderNotebooks(order);
      await onChanged();
    },
    onError: setError,
  });

  const create = async () => {
    setError(undefined);
    if (!newName.trim()) return;
    try {
      await notesApi.createNotebook({ name: newName.trim(), color: newColor ?? null });
      setNewName('');
      setNewColor(undefined);
      await onChanged();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const commitRename = async (id: string) => {
    const name = editingName.trim();
    setEditingId(null);
    if (!name) return;
    try {
      await notesApi.updateNotebook(id, { name });
      await onChanged();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const changeColor = async (nb: Notebook, color?: NoteColorKey) => {
    try {
      await notesApi.updateNotebook(nb.id, { color: color ?? null });
      await onChanged();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const remove = async (nb: Notebook) => {
    const count = noteCounts[nb.id] ?? 0;
    if (!window.confirm(t('notes.deleteNotebookConfirm', { name: nb.name, count: String(count) }))) return;
    try {
      await notesApi.deleteNotebook(nb.id);
      await onChanged();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  return (
    <div className="modal-overlay">
      <div className="modal notebook-modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h3>{t('notes.notebookTitle')}</h3>
          <button className="icon-btn" onClick={onClose} title={t('common.close')}>
            <IconClose size={18} />
          </button>
        </div>

        {error && <div className="form-error">{error}</div>}

        <div className="notebook-list">
          {groups.map((g) => {
            const nb = g.items[0];
            const gp = groupProps(g.key);
            return (
              <div
                className={`notebook-row ${gp.over ? 'drag-over' : ''}`}
                key={g.key}
                draggable={gp.draggable}
                onDragStart={gp.onDragStart}
                onDragOver={gp.onDragOver}
                onDrop={gp.onDrop}
                onDragEnd={gp.onDragEnd}
              >
                <IconGrip size={14} className="notebook-grip" />
                <NoteColorDot color={nb.color} size={10} />
                {editingId === nb.id ? (
                  <input
                    autoFocus
                    value={editingName}
                    onChange={(e) => setEditingName(e.target.value)}
                    onBlur={() => void commitRename(nb.id)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') void commitRename(nb.id);
                      if (e.key === 'Escape') setEditingId(null);
                    }}
                  />
                ) : (
                  <span
                    className="notebook-name"
                    title={t('notes.renameHint')}
                    onDoubleClick={() => { setEditingId(nb.id); setEditingName(nb.name); }}
                  >
                    {nb.name}
                  </span>
                )}
                <span className="group-count">{noteCounts[nb.id] ?? 0}</span>
                <NoteColorPicker value={nb.color} onChange={(c) => void changeColor(nb, c)} allowNone={false} />
                <button className="row-remove" onClick={() => void remove(nb)} title={t('common.delete')}>
                  <IconTrash size={14} />
                </button>
              </div>
            );
          })}
        </div>

        <div className="notebook-add">
          <input
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            placeholder={t('notes.notebookNamePlaceholder')}
            onKeyDown={(e) => { if (e.key === 'Enter') void create(); }}
          />
          <NoteColorPicker value={newColor} onChange={setNewColor} />
          <button className="btn primary small" type="button" onClick={() => void create()} disabled={!newName.trim()}>
            {t('common.add')}
          </button>
        </div>
      </div>
    </div>
  );
}

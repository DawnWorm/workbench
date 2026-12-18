import { useEffect, useRef, useState } from 'react';
import { api } from '../api/client';
import {
  categoryOrderOf,
  flattenOrder,
  moveGroup,
  moveItemWithinGroup,
  type Group,
} from './grouping';

/**
 * 拖拽排序：模块页、工具页、笔记页共用。
 * - 条目仅在所属分组内移动；分组标题可跨组移动以调整分类顺序
 * - 拖拽结束立即提交持久化：默认 POST /api/reorder；传 submit 时由调用方决定
 */
export function useDragReorder<T extends { id: string }>(opts: {
  /** 默认 /api/reorder 的排序类型；与 submit 至少传一个 */
  kind?: 'module' | 'tool' | 'pipeline';
  /** 自定义提交（如笔记 / 笔记本排序）；传入后不再访问 /api/reorder */
  submit?: (next: Group<T>[]) => Promise<void>;
  baseGroups: Group<T>[];
  sortMode: boolean;
  onError?: (msg: string) => void;
}) {
  const { kind, baseGroups, sortMode, onError } = opts;
  const [localGroups, setLocalGroups] = useState<Group<T>[] | null>(null);
  const [dragOverKey, setDragOverKey] = useState<string | null>(null);
  const dragSrc = useRef<{ kind: 'item' | 'group'; id: string; groupKey: string } | null>(null);

  // 退出排序模式时清空临时顺序，回到服务端顺序
  useEffect(() => {
    if (!sortMode) {
      setLocalGroups(null);
      setDragOverKey(null);
      dragSrc.current = null;
    }
  }, [sortMode]);

  const groups = localGroups ?? baseGroups;

  const submit = async (next: Group<T>[]) => {
    setLocalGroups(next);
    try {
      if (opts.submit) {
        await opts.submit(next);
      } else if (kind) {
        await api.post('/api/reorder', {
          kind,
          categoryOrder: categoryOrderOf(next),
          order: flattenOrder(next),
        });
      }
    } catch (e) {
      onError?.((e as Error).message);
      setLocalGroups(null);
    }
  };

  const reset = () => {
    setLocalGroups(null);
    setDragOverKey(null);
    dragSrc.current = null;
  };

  /** 条目拖拽属性（仅在排序模式下启用） */
  const itemProps = (id: string, groupKey: string) => {
    if (!sortMode) return { draggable: false as const, over: false };
    return {
      draggable: true as const,
      over: dragOverKey === id,
      onDragStart: (e: React.DragEvent) => {
        dragSrc.current = { kind: 'item', id, groupKey };
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', id);
      },
      onDragOver: (e: React.DragEvent) => {
        const src = dragSrc.current;
        if (!src || src.kind !== 'item' || src.groupKey !== groupKey || src.id === id) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
        setDragOverKey(id);
      },
      onDrop: (e: React.DragEvent) => {
        e.preventDefault();
        const src = dragSrc.current;
        setDragOverKey(null);
        if (!src || src.kind !== 'item' || src.groupKey !== groupKey) return;
        const next = moveItemWithinGroup(groups, groupKey, src.id, id);
        dragSrc.current = null;
        void submit(next);
      },
      onDragEnd: () => {
        dragSrc.current = null;
        setDragOverKey(null);
      },
    };
  };

  /** 分组标题拖拽属性（仅在排序模式下启用） */
  const groupProps = (key: string) => {
    if (!sortMode) return { draggable: false as const, over: false };
    return {
      draggable: true as const,
      over: dragOverKey === `g:${key}`,
      onDragStart: (e: React.DragEvent) => {
        dragSrc.current = { kind: 'group', id: key, groupKey: key };
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', key);
      },
      onDragOver: (e: React.DragEvent) => {
        const src = dragSrc.current;
        if (!src || src.kind !== 'group' || src.id === key) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
        setDragOverKey(`g:${key}`);
      },
      onDrop: (e: React.DragEvent) => {
        e.preventDefault();
        const src = dragSrc.current;
        setDragOverKey(null);
        if (!src || src.kind !== 'group') return;
        const next = moveGroup(groups, src.id, key);
        dragSrc.current = null;
        void submit(next);
      },
      onDragEnd: () => {
        dragSrc.current = null;
        setDragOverKey(null);
      },
    };
  };

  return { groups, itemProps, groupProps, reset };
}

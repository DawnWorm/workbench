import { useMemo } from 'react';
import {
  parseNoteExecUnits,
  type ExecPlatform,
  type NoteExecSession,
} from '@workbench/shared';
import { useHostPlatform } from '../../hooks/useHostPlatform';
import { EnhancedMarkdown } from '../markdown/EnhancedMarkdown';
import { ExecUnitBlock } from './ExecUnitBlock';
import { resolveNoteAssetUrl } from './noteMarkdown';
import { stripExecComments } from './noteExecEditor';

export interface NoteExecMarkdownProps {
  text: string;
  noteId: string;
  /** 笔记是否可执行（服务端准入仍以服务端为准） */
  executable: boolean;
  /** 目标平台；省略按当前浏览器环境推导 */
  platform?: ExecPlatform;
  /** 运行中/最近一次会话，用于展示单元状态与输出 */
  session?: NoteExecSession | null;
  /** 单块执行 */
  onRunUnit?: (unitId: string) => void;
  /** 取消当前会话（运行中单元显示取消按钮） */
  onCancel?: () => void;
}

/**
 * 可执行笔记正文渲染：按共享解析器分段，
 * markdown 段复用 EnhancedMarkdown，执行单元段渲染为 ExecUnitBlock。
 */
export function NoteExecMarkdown({
  text,
  noteId,
  executable,
  platform,
  session,
  onRunUnit,
  onCancel,
}: NoteExecMarkdownProps) {
  const hostPlatform = useHostPlatform();
  const resolvedPlatform = platform ?? hostPlatform;
  const parsed = useMemo(
    () => parseNoteExecUnits(text, resolvedPlatform),
    [text, resolvedPlatform],
  );

  if (!text.trim()) return null;

  return (
    <div className="note-exec-markdown">
      {parsed.segments.map((segment, index) => {
        if (segment.type === 'markdown') {
          return (
            <EnhancedMarkdown
              key={`md:${index}`}
              text={stripExecComments(segment.text)}
              resolveUrl={resolveNoteAssetUrl}
            />
          );
        }
        const state = session?.units.find((unit) => unit.unitId === segment.unit.id);
        const canRun =
          executable &&
          segment.state === 'selected' &&
          session?.status !== 'running' &&
          Boolean(onRunUnit);
        return (
          <ExecUnitBlock
            key={`unit:${segment.unit.id}`}
            unit={segment.unit}
            state={state}
            noteId={noteId}
            canRun={canRun}
            onRun={onRunUnit ? () => onRunUnit(segment.unit.id) : undefined}
            onCancel={onCancel}
          />
        );
      })}
    </div>
  );
}

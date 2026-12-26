import { useState } from 'react';
import type { EmbedSpec } from '@workbench/shared';
import { useI18n } from '../../i18n';
import { IconClose } from '../Icons';
import { ToolDefEditor, type ToolDefPayload } from '../ToolDefEditor';
import { PipelineDefEditor, type PipelineDefPayload } from '../PipelineDefEditor';
import type { EmbedEntity } from '../markdown/embedLoader';
import { confirmForkSave, pipelineForkSpec, toolForkSpec } from '../markdown/forkSpec';

/**
 * 「在笔记中调整」草稿编辑器弹窗（嵌入卡片与执行块共用）：
 * - 基于 activeEntity 打开结构化草稿编辑器（工具 / 流水线），不落库；
 * - 保存时构造 fork 快照并经规模闸 / 疑似密钥提示确认后回调 onSave；
 * - 引用态首次保存 → 转为本地副本（fork）；派生态 → 更新本地快照。
 */
export function ForkEditModal({
  spec,
  activeEntity,
  title,
  onSave,
  onClose,
}: {
  /** 原嵌入描述（提供 origin / unit / executable 等） */
  spec: EmbedSpec;
  /** 草稿编辑器初始实体（引用态取实体；派生态取快照回构实体） */
  activeEntity: EmbedEntity;
  title: string;
  onSave: (next: EmbedSpec) => void;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const [saving, setSaving] = useState(false);

  const submit = async (next: EmbedSpec) => {
    if (saving) return;
    setSaving(true);
    try {
      if (!(await confirmForkSave(next, t))) return;
      onSave(next);
      onClose();
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="modal-overlay"
      onClick={(e) => {
        e.stopPropagation();
        onClose();
      }}
    >
      <div className="modal embed-struct-modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h3>{t('embed.adjustTitle', { name: title })}</h3>
          <button type="button" className="icon-btn" onClick={onClose} title={t('common.close')}>
            <IconClose size={18} />
          </button>
        </div>
        {activeEntity.kind === 'tool' ? (
          <ToolDefEditor
            initial={activeEntity.tool}
            mode="draft"
            onCancel={onClose}
            onSubmit={async (payload: ToolDefPayload) => {
              await submit(toolForkSpec(spec, payload));
            }}
          />
        ) : (
          <PipelineDefEditor
            initial={activeEntity.pipeline}
            mode="draft"
            onCancel={onClose}
            onSubmit={async (payload: PipelineDefPayload) => {
              await submit(pipelineForkSpec(spec, payload));
            }}
          />
        )}
      </div>
    </div>
  );
}

import { useRef, useState } from 'react';
import type { PipelineDef, PipelineScript } from '@workbench/shared';
import { api } from '../api/client';
import { useI18n } from '../i18n';
import { IconClose } from './Icons';

/** 去掉服务端只读字段，得到可分享的脚本对象 */
function cleanScript(script: PipelineScript): Omit<PipelineScript, 'available'> {
  const { available: _a, ...rest } = script;
  return rest;
}

/** 可分享的流水线载荷（去掉 id / 时间戳 / 排序 / 只读标记） */
function pipelinePayload(p: PipelineDef, name = p.name) {
  return {
    name,
    description: p.description,
    ...(p.risk ? { risk: p.risk } : {}),
    pinned: p.pinned ?? false,
    favorite: p.favorite ?? false,
    category: p.category,
    steps: p.steps.map((s) => ({ ...s, scripts: s.scripts.map(cleanScript) })),
  };
}

/** 导入导出弹窗（结构对齐工具页） */
export function PipelineTransferModal({
  mode,
  pipelines,
  onClose,
  onDone,
}: {
  mode: 'export' | 'import';
  pipelines: PipelineDef[];
  onClose: () => void;
  onDone: (message: string) => void;
}) {
  const { t } = useI18n();
  const [tab, setTab] = useState<'export' | 'import'>(mode);

  // 导出
  const [sel, setSel] = useState<Set<string>>(() => new Set(pipelines.map((p) => p.id)));
  const toggleSel = (id: string) =>
    setSel((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const allSelected = pipelines.length > 0 && pipelines.every((p) => sel.has(p.id));

  const doExport = () => {
    const chosen = pipelines.filter((p) => sel.has(p.id));
    const list = chosen.length > 0 ? chosen : pipelines;
    if (list.length === 0) {
      onDone(t('pipelines.noSelection'));
      return;
    }
    const doc = {
      format: 'workbench-pipelines',
      version: 1,
      exportedAt: new Date().toISOString(),
      pipelines: list.map((p) => pipelinePayload(p)),
    };
    const blob = new Blob([JSON.stringify(doc, null, 2)], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `workbench-pipelines-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
    onDone(t('pipelines.exportSuccess', { count: list.length }));
  };

  // 导入
  const [importText, setImportText] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);

  const onPickFile = async (file: File | undefined) => {
    if (!file) return;
    const text = await file.text();
    setImportText(text);
  };

  const doImport = async () => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(importText);
    } catch {
      onDone(t('pipelines.invalidFormat'));
      return;
    }
    const doc = parsed as { pipelines?: unknown[] };
    const list = Array.isArray(parsed) ? parsed : doc?.pipelines;
    if (!Array.isArray(list) || list.length === 0) {
      onDone(t('pipelines.invalidFormat'));
      return;
    }
    const existing = new Set(pipelines.map((p) => p.name));
    setBusy(true);
    let count = 0;
    try {
      for (const raw of list) {
        const item = raw as Partial<PipelineDef>;
        if (!item?.name) continue;
        let name = item.name;
        let n = 2;
        while (existing.has(name)) name = `${item.name} ${t('tools.copySuffix')} ${n++}`;
        existing.add(name);
        await api.post('/api/pipelines', {
          name,
          description: item.description ?? '',
          risk: item.risk,
          pinned: false,
          favorite: false,
          category: item.category,
          steps: item.steps ?? [],
        });
        count += 1;
      }
      onDone(t('pipelines.importSuccess', { count }));
    } catch (e) {
      onDone(t('pipelines.importFail', { message: (e as Error).message }));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal-overlay">
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h3>{tab === 'export' ? t('pipelines.exportTitle') : t('pipelines.importTitle')}</h3>
          <button className="icon-btn" onClick={onClose} title={t('common.close')}>
            <IconClose size={18} />
          </button>
        </div>

        <div className="transfer-tabs">
          <button
            className={`mode-btn ${tab === 'export' ? 'active' : ''}`}
            onClick={() => setTab('export')}
          >
            {t('pipelines.exportTitle')}
          </button>
          <button
            className={`mode-btn ${tab === 'import' ? 'active' : ''}`}
            onClick={() => setTab('import')}
          >
            {t('pipelines.importTitle')}
          </button>
        </div>

        {tab === 'export' ? (
          <div className="form">
            <div className="field-hint">{t('pipelines.exportDesc')}</div>
            <div className="transfer-toolbar">
              <label className="remember-row">
                <input
                  type="checkbox"
                  checked={allSelected}
                  onChange={(e) =>
                    setSel(e.target.checked ? new Set(pipelines.map((p) => p.id)) : new Set())
                  }
                />
                {t('tools.selectAll')}
              </label>
              <span className="field-hint">{t('pipelines.batchSelected', { count: sel.size })}</span>
            </div>
            <div className="transfer-list">
              {pipelines.map((p) => (
                <label key={p.id} className="remember-row">
                  <input type="checkbox" checked={sel.has(p.id)} onChange={() => toggleSel(p.id)} />
                  {p.name}
                </label>
              ))}
            </div>
          </div>
        ) : (
          <div className="form">
            <div className="field-hint">{t('pipelines.importDesc')}</div>
            <div className="transfer-toolbar">
              <button className="btn secondary small" onClick={() => fileRef.current?.click()}>
                {t('tools.importFile')}
              </button>
              <input
                ref={fileRef}
                type="file"
                accept="application/json,.json"
                style={{ display: 'none' }}
                onChange={(e) => void onPickFile(e.target.files?.[0])}
              />
            </div>
            <textarea
              className="transfer-textarea"
              value={importText}
              placeholder={t('tools.importPlaceholder')}
              onChange={(e) => setImportText(e.target.value)}
              rows={8}
            />
          </div>
        )}

        <div className="modal-footer">
          <button className="btn secondary" onClick={onClose}>{t('common.cancel')}</button>
          {tab === 'export' ? (
            <button className="btn" onClick={doExport}>{t('pipelines.exportAction')}</button>
          ) : (
            <button className="btn" onClick={() => void doImport()} disabled={busy}>
              {t('pipelines.importAction')}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

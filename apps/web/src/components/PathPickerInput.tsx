import { useState } from 'react';
import { api } from '../api/client';
import { useI18n } from '../i18n';
import { loadHomePath } from '../hooks/useHomePath';
import { toHomeVariable } from '../paths';

/**
 * 路径输入 + 系统原生选择器按钮。
 * 点击「选择文件 / 浏览文件夹」→ 后端弹出系统对话框 → 选中后回填绝对路径。
 * homeVariable=true 时，选中的路径若位于本机 Home 下，会把 Home 前缀替换为 `${WB_HOME}`。
 */
export function PathPickerInput({
  value,
  onChange,
  kinds,
  placeholder,
  onBlur,
  homeVariable = false,
}: {
  value: string;
  onChange: (path: string) => void;
  kinds: ('file' | 'folder')[];
  placeholder?: string;
  onBlur?: () => void;
  /** 仅用于执行期会展开 WB_HOME 的字段（如步骤工作目录） */
  homeVariable?: boolean;
}) {
  const [picking, setPicking] = useState<'file' | 'folder' | null>(null);
  const [error, setError] = useState('');
  const { t } = useI18n();

  const pick = async (kind: 'file' | 'folder') => {
    setPicking(kind);
    setError('');
    try {
      const res = await api.pickPath<{ canceled: boolean; paths: string[] }>(kind);
      if (!res.canceled && res.paths.length > 0) {
        const picked = res.paths[0];
        onChange(homeVariable ? toHomeVariable(picked, await loadHomePath()) : picked);
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setPicking(null);
    }
  };

  return (
    <div className="path-picker">
      <div className="path-picker-row">
        <input
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onBlur={onBlur}
          placeholder={placeholder ?? t('common.pathPlaceholder')}
        />
        {kinds.map((kind) => (
          <button
            key={kind}
            className="btn secondary small"
            type="button"
            disabled={picking !== null}
            onClick={() => pick(kind)}
          >
            {picking === kind ? t('common.selecting') : kind === 'folder' ? t('common.browseFolder') : t('common.selectFile')}
          </button>
        ))}
      </div>
      {error && <div className="badge" style={{ color: 'var(--danger)' }}>{error}</div>}
    </div>
  );
}

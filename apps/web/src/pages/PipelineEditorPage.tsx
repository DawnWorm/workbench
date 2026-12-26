import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import type { PipelineDef } from '@workbench/shared';
import { api } from '../api/client';
import { useI18n } from '../i18n';
import { notify } from '../components/NoticeHost';
import { PipelineDefEditor, type PipelineDefPayload } from '../components/PipelineDefEditor';

/**
 * 流水线编辑页外壳：按路径加载定义 → 渲染受控 PipelineDefEditor → 保存落库。
 * 编辑器本体在 PipelineDefEditor（笔记派生弹窗复用同一组件，草稿模式不落库）。
 */
export function PipelineEditorPage({ path, active }: { path: string | null; active: boolean }) {
  const { t: tr } = useI18n();
  const navigate = useNavigate();
  // 从常驻挂载的路径推导当前编辑对象（无 id = 新建）
  const pathMatch = /^\/pipelines\/([^/]+)\/edit$/.exec(path ?? '');
  const id = pathMatch ? pathMatch[1] : undefined;
  const [initial, setInitial] = useState<PipelineDef | null | undefined>(undefined);
  const [loading, setLoading] = useState(false);

  // 进入某个编排路径时加载一次；切到其它菜单再回来不重新加载，已填内容保留
  const appliedPathRef = useRef<string | null | undefined>(undefined);
  const loadTokenRef = useRef(0);
  useEffect(() => {
    if (!active) return;
    if (appliedPathRef.current === path) return;
    appliedPathRef.current = path;
    const token = ++loadTokenRef.current;
    if (!id) {
      setInitial(null);
      setLoading(false);
      return;
    }
    setLoading(true);
    void (async () => {
      try {
        const p = await api.get<PipelineDef>(`/api/pipelines/${id}`);
        if (loadTokenRef.current !== token) return;
        setInitial(p);
      } catch (e) {
        if (loadTokenRef.current !== token) return;
        notify(tr('common.opFailed', { message: (e as Error).message }), 'error');
        setInitial(null);
      } finally {
        if (loadTokenRef.current === token) setLoading(false);
      }
    })();
  }, [active, path, id]);

  if (loading || (id && initial === undefined)) {
    return (
      <div className="page">
        <div className="empty">
          <div className="empty-title">{tr('common.loading')}</div>
        </div>
      </div>
    );
  }

  return (
    <PipelineDefEditor
      key={path ?? 'new'}
      initial={initial}
      mode="page"
      onCancel={() => navigate('/pipelines')}
      onSubmit={async (payload: PipelineDefPayload) => {
        if (initial) {
          await api.put(`/api/pipelines/${initial.id}`, payload);
          notify(tr('pipelines.saved'), 'success');
        } else {
          await api.post<PipelineDef>('/api/pipelines', payload);
          notify(tr('pipelines.saved'), 'success');
          // 新增成功：返回列表（列表页重新挂载并刷新）；失败则停留在当前界面
          navigate('/pipelines');
        }
      }}
    />
  );
}

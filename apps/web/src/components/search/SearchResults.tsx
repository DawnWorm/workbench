import type { AppHit, LocalFileHit, WorkbenchHit } from '@workbench/shared';
import { useI18n } from '../../i18n';
import { HighlightText } from '../notes/HighlightText';
import {
  IconExternal,
  IconFile,
  IconFolder,
  IconModules,
  IconNotes,
  IconPipelines,
  IconTools,
} from '../Icons';
import type { LocalResult } from '../../hooks/useGlobalSearch';

const ENTITY_ICON: Record<WorkbenchHit['entity'], typeof IconModules> = {
  module: IconModules,
  tool: IconTools,
  pipeline: IconPipelines,
  note: IconNotes,
};

export interface SearchResultHandlers {
  onOpenWorkbench: (hit: WorkbenchHit) => void;
  onExecuteWorkbench: (hit: WorkbenchHit) => void;
  onOpenApp: (app: AppHit) => void;
  onOpenFile: (file: LocalFileHit) => void;
  onReveal: (path: string) => void;
  onOpenWith: (path: string) => void;
  onCopyPath: (path: string) => void;
}

/**
 * 结果分组（工作台 → 应用 → 文件，§5.3），整页与覆盖层共用。
 */
export function SearchResults({
  hits,
  local,
  handlers,
  pending,
  visibleCount = 30,
  hasMore = false,
  refining = false,
  onLoadMore,
}: {
  hits: WorkbenchHit[];
  local: LocalResult;
  handlers: SearchResultHandlers;
  /** 打开类动作进行中的键集合（file:<path> / app:<appId> / openWith:<path>） */
  pending?: ReadonlySet<string>;
  /** 文件结果当前展示条数（分页） */
  visibleCount?: number;
  /** 服务端提示可能还有更多 */
  hasMore?: boolean;
  /** 慢路径补齐中：禁用「加载更多」，避免合并后顺序跳动 */
  refining?: boolean;
  onLoadMore?: () => void;
}) {
  const { t } = useI18n();
  const isPending = (key: string) => Boolean(pending?.has(key));
  const files = local.files.slice(0, visibleCount);
  // 已达服务端上限（300）时不再显示「加载更多」，只保留「可能还有更多」提示
  const canLoadMore = visibleCount < local.files.length || (hasMore && (local.limit ?? 0) < 300);

  return (
    <>
      {hits.length > 0 && (
        <section className="search-group">
          <div className="search-group-head">
            <span>{t('search.groupWorkbench')}</span>
            <span className="group-count">{hits.length}</span>
          </div>
          <div className="search-hit-list">
            {hits.map((hit) => {
              const Icon = ENTITY_ICON[hit.entity];
              const canExecute = hit.actions.includes('execute');
              return (
                <div className="search-hit" key={`${hit.entity}:${hit.id}`}>
                  <button
                    type="button"
                    className="search-hit-main-btn"
                    onClick={() => handlers.onOpenWorkbench(hit)}
                    title={t('search.openHint')}
                  >
                    <span className="search-hit-icon"><Icon size={18} /></span>
                    <span className="search-hit-main">
                      <span className="search-hit-title">
                        <strong>{hit.name}</strong>
                        <span className="search-hit-entity">{t(`search.entity.${hit.entity}`)}</span>
                        {hit.matchedFields.map((field) => (
                          <span className="search-hit-field" key={field}>
                            {t(`search.field.${field}`)}
                          </span>
                        ))}
                        {hit.risk === 'high' && <span className="flag flag-risk risk-high">{t('tools.riskHigh')}</span>}
                      </span>
                      {hit.snippet ? (
                        <span className="search-hit-snippet">
                          <HighlightText text={hit.snippet.text} ranges={hit.snippet.ranges} />
                        </span>
                      ) : (
                        hit.description && <span className="search-hit-desc">{hit.description}</span>
                      )}
                    </span>
                  </button>
                  {canExecute && (
                    <span className="search-hit-actions">
                      <button type="button" className="link-btn" onClick={() => handlers.onExecuteWorkbench(hit)}>
                        {t('common.execute')}
                      </button>
                    </span>
                  )}
                </div>
              );
            })}
          </div>
        </section>
      )}

      {local.apps.length > 0 && (
        <section className="search-group">
          <div className="search-group-head">
            <span>{t('search.groupApps')}</span>
            <span className="group-count">{local.apps.length}</span>
          </div>
          <div className="search-hit-list">
            {local.apps.map((app) => (
              <div className="search-hit search-hit-static" key={app.appId}>
                <span className="search-hit-icon"><IconExternal size={18} /></span>
                <span className="search-hit-main">
                  <span className="search-hit-title">
                    <strong>{app.name}</strong>
                    <span className="search-hit-entity">{t('search.groupApps')}</span>
                  </span>
                  {app.path && <span className="search-hit-desc">{app.path}</span>}
                </span>
                <span className="search-hit-actions">
                  <button
                    type="button"
                    className="link-btn"
                    disabled={isPending(`app:${app.appId}`)}
                    onClick={() => handlers.onOpenApp(app)}
                  >
                    {isPending(`app:${app.appId}`) ? t('search.opening') : t('common.open')}
                  </button>
                  {app.path && (
                    <button
                      type="button"
                      className="link-btn"
                      disabled={isPending(`reveal:${app.path}`)}
                      onClick={() => handlers.onReveal(app.path!)}
                    >
                      {isPending(`reveal:${app.path}`) ? t('search.opening') : t('search.reveal')}
                    </button>
                  )}
                </span>
              </div>
            ))}
          </div>
        </section>
      )}

      {local.files.length > 0 && (
        <section className="search-group">
          <div className="search-group-head">
            <span>{t('search.groupFiles')}</span>
            <span className="group-count">{local.files.length}</span>
          </div>
          <div className="search-hit-list">
            {files.map((file) => (
              <div className="search-hit search-hit-static" key={file.path}>
                <span className="search-hit-icon">
                  {file.kind === 'dir' ? <IconFolder size={18} /> : <IconFile size={18} />}
                </span>
                <span className="search-hit-main">
                  <span className="search-hit-title">
                    <strong>{file.name}</strong>
                    <span className="search-hit-field">{t(`search.matchedBy.${file.matchedBy}`)}</span>
                    {file.group && <span className="search-hit-entity">{t(`search.type.${file.group}`)}</span>}
                  </span>
                  {file.snippet ? (
                    <span className="search-hit-snippet">
                      <HighlightText text={file.snippet.text} ranges={file.snippet.ranges} />
                    </span>
                  ) : (
                    <span className="search-hit-desc">{file.path}</span>
                  )}
                </span>
                <span className="search-hit-actions">
                  <button
                    type="button"
                    className="link-btn"
                    disabled={isPending(`file:${file.path}`)}
                    onClick={() => handlers.onOpenFile(file)}
                  >
                    {isPending(`file:${file.path}`) ? t('search.opening') : t('common.open')}
                  </button>
                  <button
                    type="button"
                    className="link-btn"
                    disabled={isPending(`reveal:${file.path}`)}
                    onClick={() => handlers.onReveal(file.path)}
                  >
                    {isPending(`reveal:${file.path}`) ? t('search.opening') : t('search.reveal')}
                  </button>
                  {file.kind === 'file' && (
                    <button
                      type="button"
                      className="link-btn"
                      disabled={isPending(`openWith:${file.path}`)}
                      onClick={() => handlers.onOpenWith(file.path)}
                    >
                      {isPending(`openWith:${file.path}`) ? t('search.opening') : t('search.openWith')}
                    </button>
                  )}
                  <button type="button" className="link-btn" onClick={() => handlers.onCopyPath(file.path)}>
                    {t('search.copyPath')}
                  </button>
                </span>
              </div>
            ))}
          </div>
          <div className="search-more">
            <span className="field-hint">
              {t('search.shownCount', { shown: files.length, total: local.files.length })}
              {hasMore ? t('search.maybeMore') : ''}
            </span>
            {canLoadMore && onLoadMore && (
              <button
                type="button"
                className="btn secondary small"
                disabled={refining}
                onClick={onLoadMore}
              >
                {refining ? t('search.loadingMore') : t('search.loadMore')}
              </button>
            )}
          </div>
        </section>
      )}

      {local.name.truncated && <div className="field-hint">{t('search.truncated')}</div>}
    </>
  );
}

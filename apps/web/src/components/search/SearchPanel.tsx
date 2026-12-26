import { useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import type { RiskLevel, WorkbenchHit } from '@workbench/shared';
import { useI18n } from '../../i18n';
import { useGlobalSearch } from '../../hooks/useGlobalSearch';
import { useHostPlatform } from '../../hooks/useHostPlatform';
import { notify } from '../NoticeHost';
import { IconChevronDown, IconExternal, IconFile, IconInbox, IconModules, IconSearch } from '../Icons';
import { RiskConfirmHost, useRiskConfirm } from '../RiskConfirmHost';
import { notesApi } from '../../api/notes';
import { resolveNoteExecRisk } from '../notes/noteExecRisk';
import { AdvancedPanel } from './AdvancedPanel';
import { IndexNotice } from './IndexNotice';
import { OpenWithPicker } from './OpenWithPicker';
import { SearchBox } from './SearchBox';
import { SearchResults, type SearchResultHandlers } from './SearchResults';
import {
  chooseOpenWith,
  copyText,
  executeWorkbenchAction,
  openInstalledApp,
  openLocalFile,
  openWithOptions,
  revealLocalPath,
} from './actions';

const ENTITY_ROUTE: Record<WorkbenchHit['entity'], string> = {
  module: '/modules',
  tool: '/tools',
  pipeline: '/pipelines',
  note: '/notes',
};

function dirBaseName(path: string): string {
  const parts = path.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? path;
}

/**
 * 查找面板（§5.1）：整页与 `Cmd/Ctrl+K` 覆盖层共用。
 * 检索框 + 高级选项 + 门禁提示 + 结果分组 + 动作（含执行前风险确认）。
 */
export function SearchPanel({
  autoFocus,
  showShortcut,
  onNavigate,
}: {
  autoFocus?: boolean;
  showShortcut?: boolean;
  /** 发生页面跳转时回调（覆盖层用它关闭自己） */
  onNavigate?: () => void;
}) {
  const { t } = useI18n();
  const navigate = useNavigate();
  const search = useGlobalSearch();
  const risk = useRiskConfirm();
  const hostPlatform = useHostPlatform();
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [openWith, setOpenWith] = useState<{ path: string; options: Array<{ id: string; label: string }> } | null>(null);

  const goSettings = () => {
    navigate('/settings?tab=search');
    onNavigate?.();
  };

  const fail = (e: unknown) => notify((e as Error)?.message ?? t('common.error'), 'error');

  // 打开类动作去重 + 加载态：同一目标进行中不重复请求
  const [pending, setPending] = useState<Set<string>>(new Set());
  const pendingRef = useRef<Set<string>>(new Set());
  const runWithPending = (key: string, fn: () => Promise<void>) => {
    if (pendingRef.current.has(key)) return;
    pendingRef.current.add(key);
    setPending(new Set(pendingRef.current));
    void fn()
      .catch((e) =>
        notify(t('search.openFailed', { message: (e as Error)?.message ?? t('common.error') }), 'error'),
      )
      .finally(() => {
        pendingRef.current.delete(key);
        setPending(new Set(pendingRef.current));
      });
  };

  const handlers: SearchResultHandlers = {
    onOpenWorkbench: (hit) => {
      navigate(`${ENTITY_ROUTE[hit.entity]}?focus=${encodeURIComponent(hit.id)}`);
      onNavigate?.();
    },
    onExecuteWorkbench: (hit) => {
      void (async () => {
        // 笔记执行：与预览弹框同一守卫口径，按正文单元聚合最高风险（引用 + 派生）；其它实体沿用命中项 risk
        let riskLevel: RiskLevel | undefined = hit.risk;
        if (hit.entity === 'note') {
          try {
            const note = await notesApi.getNote(hit.id);
            riskLevel = await resolveNoteExecRisk(note.body ?? '', hostPlatform);
          } catch {
            /* 取不到正文回退命中项 risk（未设置按 low，仍须确认） */
          }
        }
        risk.ask({
          name: hit.name,
          risk: riskLevel,
          detail: t(`search.entity.${hit.entity}`),
          onConfirm: async () => {
            try {
              await executeWorkbenchAction(hit, { navigate, t });
            } catch (e) {
              fail(e);
            }
            onNavigate?.();
          },
        });
      })();
    },
    onOpenApp: (app) => runWithPending(`app:${app.appId}`, () => openInstalledApp(app)),
    onOpenFile: (file) => runWithPending(`file:${file.path}`, () => openLocalFile(file.path)),
    onReveal: (path) => runWithPending(`reveal:${path}`, () => revealLocalPath(path)),
    onOpenWith: (path) =>
      runWithPending(`openWith:${path}`, async () => {
        const options = await openWithOptions(path);
        setOpenWith({ path, options });
      }),
    onCopyPath: (path) =>
      void copyText(path).catch(() => notify(t('search.copyFailed'), 'error')),
  };

  const submit = () => search.submit();

  const hasQuery = search.hasSearched;
  const defaultDirs = search.settings?.defaultDirs ?? [];
  const enabledTypes = search.settings?.index.typeGroups ?? [];
  const filterCount =
    search.advanced.dirs.length +
    search.advanced.types.length +
    search.advanced.exts.length +
    (search.advanced.scope !== 'all' ? 1 : 0) +
    (search.advanced.mode !== 'name+content' ? 1 : 0);

  return (
    <div className="search-panel">
      <SearchBox
        value={search.q}
        onChange={(value) => (value ? search.setQ(value) : search.clear())}
        onSubmit={submit}
        autoFocus={autoFocus}
        showShortcut={showShortcut}
      />

      <IndexNotice
        status={search.status}
        contentEnabled={search.contentEnabled}
        onGoSettings={goSettings}
      />

      <div className="search-toolbar">
        <button
          type="button"
          className={`link-btn search-advanced-toggle ${advancedOpen ? 'active' : ''}`}
          aria-expanded={advancedOpen}
          onClick={() => setAdvancedOpen((v) => !v)}
        >
          {t('search.advanced')}
          {filterCount > 0 && <span className="search-filter-count">{filterCount}</span>}
          <IconChevronDown size={14} className={`search-chevron ${advancedOpen ? 'open' : ''}`} />
        </button>
        <span className="field-hint search-toolbar-hint">{t('search.advancedHint')}</span>
      </div>

      {advancedOpen && (
        <AdvancedPanel
          advanced={search.advanced}
          onChange={search.setAdvanced}
          defaultDirs={defaultDirs}
          enabledTypes={enabledTypes}
          contentAvailable={search.contentAvailable}
          onGoSettings={goSettings}
        />
      )}

      {search.error && <div className="callout danger">{search.error}</div>}

      {!hasQuery ? (
        <div className="search-idle">
          <div className="search-idle-intro">
            <span className="search-idle-icon"><IconSearch size={20} /></span>
            <div>
              <div className="search-idle-title">{t('search.idleTitle')}</div>
              <div className="field-hint">{t('search.idleDesc')}</div>
            </div>
          </div>

          <div className="search-scope-grid">
            <div className="search-scope-card">
              <span className="search-scope-icon"><IconModules size={18} /></span>
              <div className="search-scope-text">
                <div className="search-scope-title">{t('search.scopeWorkbenchTitle')}</div>
                <div className="search-scope-desc">{t('search.scopeWorkbenchDesc')}</div>
              </div>
            </div>
            <div className="search-scope-card">
              <span className="search-scope-icon"><IconExternal size={18} /></span>
              <div className="search-scope-text">
                <div className="search-scope-title">{t('search.scopeAppsTitle')}</div>
                <div className="search-scope-desc">{t('search.scopeAppsDesc')}</div>
              </div>
            </div>
            <div className="search-scope-card">
              <span className="search-scope-icon"><IconFile size={18} /></span>
              <div className="search-scope-text">
                <div className="search-scope-title">{t('search.scopeFilesTitle')}</div>
                <div className="search-scope-desc">{t('search.scopeFilesDesc')}</div>
              </div>
              <span className={`search-scope-badge ${search.contentAvailable ? 'on' : ''}`}>
                {search.contentAvailable ? t('search.scopeContentOn') : t('search.scopeContentOff')}
              </span>
            </div>
          </div>

          {search.recent.length > 0 && (
            <section className="search-idle-section">
              <div className="search-idle-head">
                <span>{t('search.recent')}</span>
                <button type="button" className="link-btn" onClick={search.clearRecent}>
                  {t('common.clear')}
                </button>
              </div>
              <div className="search-chips">
                {search.recent.map((item) => (
                  <button key={item} type="button" className="search-chip" onClick={() => search.submit(item)}>
                    {item}
                  </button>
                ))}
              </div>
            </section>
          )}
          {defaultDirs.length > 0 && (
            <section className="search-idle-section">
              <div className="search-idle-head">
                <span>{t('search.defaultDirs')}</span>
              </div>
              <div className="search-chips">
                {defaultDirs.map((dir) => (
                  <button
                    key={dir}
                    type="button"
                    className="search-chip"
                    title={dir}
                    onClick={() => {
                      search.setAdvanced({ ...search.advanced, dirs: [dir] });
                      setAdvancedOpen(true);
                    }}
                  >
                    {dirBaseName(dir)}
                  </button>
                ))}
              </div>
            </section>
          )}
        </div>
      ) : (search.loading || search.refining) && search.total === 0 ? (
        <div className="empty">
          <div className="empty-title">
            {search.refining ? t('search.refining') : t('common.loading')}
          </div>
          {search.refining && <div className="empty-desc">{t('search.refiningHint')}</div>}
        </div>
      ) : search.total === 0 ? (
        <div className="empty search-empty">
          <div className="empty-icon"><IconInbox size={28} /></div>
          <div className="empty-title">{t('search.emptyTitle')}</div>
          <div className="empty-desc">{t('search.emptyDesc')}</div>
          <div className="search-empty-actions">
            <button type="button" className="btn secondary small" onClick={() => setAdvancedOpen(true)}>
              {t('search.advanced')}
            </button>
            <button type="button" className="btn secondary small" onClick={() => search.clear()}>
              {t('common.clear')}
            </button>
          </div>
        </div>
      ) : (
        <>
          {search.refining && <div className="field-hint search-refining">{t('search.refiningHint')}</div>}
          <SearchResults
            hits={search.hits}
            local={search.local}
            handlers={handlers}
            pending={pending}
            visibleCount={search.visibleCount}
            hasMore={search.hasMore}
            refining={search.refining}
            onLoadMore={search.loadMore}
          />
        </>
      )}

      {openWith && (
        <OpenWithPicker
          path={openWith.path}
          options={openWith.options}
          onChoose={(optionId) => {
            const target = openWith.path;
            setOpenWith(null);
            void chooseOpenWith(target, optionId).catch(fail);
          }}
          onClose={() => setOpenWith(null)}
        />
      )}

      <RiskConfirmHost request={risk.request} onClose={risk.close} />
    </div>
  );
}

import { SearchPanel } from '../components/search/SearchPanel';

/**
 * 查找页（`/search`）：整页复用 `SearchPanel`（与 `Cmd/Ctrl+K` 覆盖层同一套组件）。
 */
export function SearchPage() {
  return (
    <div className="search-page">
      <SearchPanel autoFocus showShortcut />
    </div>
  );
}

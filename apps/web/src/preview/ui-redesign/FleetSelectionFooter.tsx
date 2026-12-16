import './legacy-fleet-list.css';

const controls='/assets/preview-ui/carrier-controls/';
/** Original fd40f1ca: select all, status order, continue — fixed below the roster. */
export function FleetSelectionFooter({hasSelection,busy=false,sortByStatus,onSelectAll,onSort,onContinue}:{hasSelection:boolean;busy?:boolean;sortByStatus:boolean;onSelectAll():void;onSort():void;onContinue():void}) {
 return <footer className="fleet-selection-footer fleet-selection-footer--dispatch">
  <button disabled={busy} onClick={onSelectAll}><img src={`${controls}confirm.svg`} alt=""/>{hasSelection?'取消选择':'全部选择'}</button>
  <button disabled={busy} aria-pressed={sortByStatus} onClick={onSort}>按状态排序<span className="fleet-selection-sort-icon" aria-hidden="true"><svg viewBox="0 0 32 32"><path d="M25 12A10 10 0 1 0 26 20"/><path d="m20 5 7 7-10 1"/></svg></span></button>
  <button disabled={!hasSelection||busy} onClick={onContinue}>继续<img src={`${controls}next.svg`} alt=""/></button>
 </footer>;
}

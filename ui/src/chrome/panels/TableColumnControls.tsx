import { Children, Fragment, isValidElement, useContext, useId, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Button } from "../controls/Button";
import { useDismissibleLayer } from "../controls/useDismissibleLayer";
import { sortIndicator, type SortState } from "../sortColumns";
import { PanelHeaderActionsSlotContext } from "./headerSlot";
import { ColumnResizeHandle, useResizableColumns } from "./ResizableColumns";
import { useColumnDrag } from "./useColumnDrag";
import { IconGear } from "./tv/tvIcons";
import type { ColumnLayout, ColumnSettingsTable, TableColumn } from "./tableColumnLayout";
import "./tableColumns.css";

export const columnTableStyle: CSSProperties = { width: "100%", tableLayout: "fixed", borderCollapse: "collapse" };

export function useTableWidths(layout: ColumnLayout, availableWidth?: number) {
  return useResizableColumns(layout.widths, layout.visible, layout.resize, availableWidth);
}

export function TableColumnHeaders({ layout, resize, sort, onSort, style, description, resizeId, indicator, sortableClass, highlightSort = true }: {
  layout: ColumnLayout;
  resize: ReturnType<typeof useTableWidths>;
  sort?: SortState;
  onSort?: (col: string) => void;
  style?: (column: TableColumn) => CSSProperties;
  description?: (column: TableColumn) => string | null;
  resizeId?: string;
  indicator?: boolean;
  sortableClass?: boolean;
  highlightSort?: boolean;
}) {
  const columns = layout.visible;
  const focusHeader = useRef<HTMLButtonElement>(null);
  const visibleKeys = columns.map(column => column.col).join(",");
  const drag = useColumnDrag(visibleKeys, layout.move);
  useLayoutEffect(() => {
    const header = focusHeader.current;
    if (!header) return;
    focusHeader.current = null;
    header.focus({ preventScroll: true });
    header.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [visibleKeys]);

  return columns.map((column, index) => {
    const sortable = !!onSort && column.sortable !== false;
    const sorted = sortable && sort?.col === column.col;
    const movable = !column.fixed;
    const name = column.headerLabel ?? (column.label || column.settingsLabel || column.col);
    const detail = description?.(column) ?? undefined;
    const title = detail ? `${column.title ?? name} · ${detail}` : column.title;
    return <th key={column.col} data-column={column.col} scope="col" aria-label={name}
      aria-description={detail} title={title}
      aria-sort={sorted ? sort.dir === "asc" ? "ascending" : "descending" : undefined}
      className={`col-head${sortableClass && sortable ? " sortable" : ""}${sorted && indicator !== false && highlightSort ? " sort-active" : ""}`}
      style={style?.(column)}
      data-reorderable={movable ? "" : undefined}
      data-insert={drag.marker?.column === column.col && movable ? drag.marker.side : undefined}
      onPointerDown={() => drag.consumedClick()}
      onClick={sortable ? (event) => {
        const consumed = drag.consumedClick();
        if (!consumed || event.detail === 0) onSort?.(column.col);
      } : undefined}>
      <button type="button" className="table-column-label" aria-label={name} aria-description={detail}
        disabled={!sortable && !movable}
        aria-keyshortcuts={movable ? "Alt+ArrowLeft Alt+ArrowRight" : undefined}
        onPointerDown={movable ? event => drag.start(column.col, event) : undefined}
        onKeyDown={movable ? (event) => {
          if (!event.altKey || (event.key !== "ArrowLeft" && event.key !== "ArrowRight")) return;
          event.preventDefault();
          event.stopPropagation();
          const left = event.key === "ArrowLeft";
          const neighbor = columns[index + (left ? -1 : 1)];
          if (!neighbor || neighbor.fixed) return;
          focusHeader.current = event.currentTarget;
          layout.move(column.col, { column: neighbor.col, side: left ? "before" : "after" });
        } : undefined}>
        {column.label}{sorted && indicator !== false ? ` ${sortIndicator(sort, column.col)}` : ""}
      </button>
      <ColumnResizeHandle column={column} width={resize.widths[column.col]}
        {...(resizeId ? { testId: `${resizeId}-resize-${column.col}` } : {})}
        onMouseDown={event => resize.startResize(column.col, event)}
        onDoubleClick={() => resize.autoFit(column.col)}
        onKeyDown={event => resize.onKeyDown(column.col, event)} />
    </th>;
  });
}

// Account rows include several conditional variants. Resolve their existing
// formatted cells by ID so the same order applies to every variant.
export function OrderedColumnCells({ layout, children }: { layout: ColumnLayout; children: ReactNode }) {
  const cells = new Map<string, ReactNode>();
  Children.forEach(children, cell => {
    if (isValidElement<{ "data-column"?: string }>(cell) && cell.props["data-column"]) {
      cells.set(cell.props["data-column"], cell);
    }
  });
  return layout.visible.map(({ col }) => <Fragment key={col}>{cells.get(col) ?? <td data-column={col} />}</Fragment>);
}

export function TableSettingsGear({ name, tables, initialTable, inline, filters, onOpen }: {
  name: string;
  tables: ColumnSettingsTable[];
  initialTable?: string;
  inline?: boolean;
  filters?: (close: () => void) => ReactNode;
  onOpen?: () => void;
}) {
  const slot = useContext(PanelHeaderActionsSlotContext);
  const trigger = useRef<HTMLButtonElement>(null);
  const dialog = useRef<HTMLDivElement>(null);
  const id = useId();
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState(filters ? "filters" : "columns");
  const [selected, setSelected] = useState(initialTable ?? tables[0].id);
  const [position, setPosition] = useState<CSSProperties>();
  const table = tables.find(table => table.id === selected) ?? tables[0];
  const close = () => { setOpen(false); trigger.current?.focus({ preventScroll: true }); };
  useDismissibleLayer(dialog, () => setOpen(false), { enabled: open, anchor: trigger.current });
  useLayoutEffect(() => {
    const anchor = trigger.current;
    const view = anchor?.ownerDocument.defaultView;
    if (!open || !anchor || !view) return;
    const place = () => {
      const rect = anchor.getBoundingClientRect();
      const width = Math.min(328, view.innerWidth - 8);
      const above = rect.top - 8;
      const below = view.innerHeight - rect.bottom - 8;
      const left = Math.max(4, Math.min(rect.right - width, view.innerWidth - width - 4));
      setPosition(above > below
        ? { left, width, bottom: view.innerHeight - rect.top + 4, maxHeight: above }
        : { left, width, top: rect.bottom + 4, maxHeight: below });
    };
    place();
    dialog.current?.focus({ preventScroll: true });
    view.addEventListener("resize", place);
    view.addEventListener("scroll", place, true);
    return () => {
      view.removeEventListener("resize", place);
      view.removeEventListener("scroll", place, true);
    };
  }, [open]);
  const gear = <button ref={trigger} type="button" className="scanner-header-icon" aria-label={`${name} settings`}
    title={`${name} settings`} aria-haspopup="dialog" aria-expanded={open} aria-controls={open ? id : undefined}
    onPointerDown={event => event.stopPropagation()} onMouseDown={event => event.stopPropagation()}
    onClick={() => {
      if (open) close();
      else {
        setSelected(initialTable ?? tables[0].id);
        onOpen?.();
        setOpen(true);
      }
    }}><IconGear size={13} /></button>;

  const hiddenSort = table.sort && table.hidden.includes(table.sort.col)
    ? table.options.find(column => column.col === table.sort?.col) : undefined;
  return <>
    {inline || slot === undefined ? gear : slot && createPortal(gear, slot)}
    {open && createPortal(<div ref={dialog} id={id} className="popover table-settings-dialog" role="dialog"
      tabIndex={-1} aria-label={`${name} settings`} style={position}>
      <div className="table-settings-heading"><strong>{name} settings</strong>
        <button type="button" className="scanner-header-icon" aria-label={`Close ${name} settings`} onClick={close}>×</button>
      </div>
      {filters && <div className="table-settings-tabs" role="tablist" aria-label="Scanner settings sections">
        {["filters", "columns"].map(section => <button key={section} type="button" role="tab"
          id={`${id}-tab-${section}`} aria-controls={`${id}-${section}`} aria-selected={tab === section}
          tabIndex={tab === section ? 0 : -1} onKeyDown={event => {
            if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
            event.preventDefault();
            const next = event.key === "Home" || (event.key !== "End" && section === "columns") ? "filters" : "columns";
            setTab(next);
            event.currentTarget.ownerDocument.getElementById(`${id}-tab-${next}`)?.focus();
          }}
          onClick={() => setTab(section)}>{section === "filters" ? "Filters" : "Columns"}</button>)}
      </div>}
      {filters && <div className="table-settings-body scanner-filter-settings" hidden={tab !== "filters"}
        id={`${id}-filters`} role="tabpanel" aria-labelledby={`${id}-tab-filters`}>{tab === "filters" && filters(close)}</div>}
        <div className="table-settings-body" hidden={tab !== "columns"} id={`${id}-columns`} role={filters ? "tabpanel" : undefined}
          aria-labelledby={filters ? `${id}-tab-columns` : undefined}>
          {tables.length > 1 && <label className="table-settings-picker">Table
            <select className="field" value={table.id} onChange={event => setSelected(event.target.value)}>
              {tables.map(candidate => <option key={candidate.id} value={candidate.id}>{candidate.label}</option>)}
            </select>
          </label>}
          <div className="table-settings-fields" role="group" aria-label={`${table.label} columns`}>
            {table.options.map(column => <label key={column.col}>
              <input type="checkbox" aria-label={column.settingsLabel ?? column.label} disabled={!!(column.required || column.fixed)}
                checked={!table.hidden.includes(column.col)} onChange={() => table.toggle(column.col)} />
              {column.settingsLabel ?? column.label}
              {(column.required || column.fixed) && <small>Always shown</small>}
            </label>)}
            {hiddenSort && <div className="table-settings-sort">
              <span>Sorted by {hiddenSort.settingsLabel ?? hiddenSort.label} (hidden)</span>
              {table.restoreSort && <Button onClick={() => { table.restoreSort?.(); dialog.current?.focus({ preventScroll: true }); }}>{table.restoreSortLabel ?? "Restore default sort"}</Button>}
            </div>}
          </div>
          <div className="table-settings-footer"><span>Changes apply immediately</span><Button onClick={table.reset}>Reset columns</Button></div>
        </div>
    </div>, trigger.current?.ownerDocument.body ?? document.body)}
  </>;
}

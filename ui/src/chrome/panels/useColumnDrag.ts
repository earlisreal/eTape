import { useEffect, useRef, useState, type PointerEvent } from "react";

type DropTarget = { column: string; side: "before" | "after" };

export function useColumnDrag(
  visibleKeys: string,
  move: (column: string, target: DropTarget) => void,
) {
  const [marker, setMarker] = useState<DropTarget>();
  const cancel = useRef<() => void>(null);
  const suppressClick = useRef(false);
  useEffect(() => () => cancel.current?.(), [visibleKeys]);
  const consumedClick = () => {
    const consumed = suppressClick.current;
    suppressClick.current = false;
    return consumed;
  };

  const start = (column: string, event: PointerEvent<HTMLButtonElement>) => {
    const scroller = event.currentTarget.closest("table")?.parentElement;
    const cell = event.currentTarget.closest("th");
    const header = cell?.closest("thead");
    if (event.button !== 0 || !event.isPrimary || !scroller || !cell || !header) return;
    cancel.current?.();
    suppressClick.current = false;
    const handle = event.currentTarget;
    const pointerId = event.pointerId;
    const startX = event.clientX;
    let x = startX;
    const startY = event.clientY;
    let y = startY;
    let dragging = false;
    let frame = 0;

    const hitTest = (): DropTarget | undefined => {
      const view = scroller.getBoundingClientRect();
      const row = cell.getBoundingClientRect();
      if (x < view.left || x > view.left + scroller.clientWidth ||
        y < Math.max(row.top, view.top) || y > Math.min(row.bottom, view.top + scroller.clientHeight)) return;
      const cells = Array.from(header.querySelectorAll<HTMLTableCellElement>("th[data-column]"));
      const hit = cells.find((cell) => {
        const rect = cell.getBoundingClientRect();
        return x >= rect.left && x < rect.right;
      });
      if (!hit?.hasAttribute("data-reorderable")) return;
      const movable = cells.filter(cell => cell.hasAttribute("data-reorderable"));
      const next = movable.find((cell) => {
        const rect = cell.getBoundingClientRect();
        return x < rect.left + rect.width / 2;
      });
      const target = next ?? movable.at(-1);
      if (target?.dataset.column) return { column: target.dataset.column, side: next ? "before" : "after" };
    };

    const paint = () => {
      frame = 0;
      const target = hitTest();
      setMarker((previous) => previous?.column === target?.column && previous?.side === target?.side ? previous : target);
      if (target) {
        const view = scroller.getBoundingClientRect();
        const edge = Math.min(28, scroller.clientWidth / 4);
        const previousScroll = scroller.scrollLeft;
        if (x < view.left + edge) scroller.scrollLeft -= 10;
        else if (x > view.left + scroller.clientWidth - edge) scroller.scrollLeft += 10;
        if (previousScroll !== scroller.scrollLeft) frame = requestAnimationFrame(paint);
      }
    };
    const stop = () => {
      cancelAnimationFrame(frame);
      handle.removeEventListener("pointermove", onMove);
      handle.removeEventListener("pointerup", onUp);
      handle.removeEventListener("lostpointercapture", stop);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("blur", stop);
      if (handle.hasPointerCapture(pointerId)) handle.releasePointerCapture(pointerId);
      cancel.current = null;
      setMarker(undefined);
    };
    const updatePointer = (pointer: globalThis.PointerEvent) => {
      x = pointer.clientX;
      y = pointer.clientY;
      if (Math.hypot(x - startX, y - startY) >= 4) {
        dragging = true;
        suppressClick.current = true;
      }
    };
    const onMove = (pointer: globalThis.PointerEvent) => {
      if (pointer.pointerId !== pointerId) return;
      updatePointer(pointer);
      if (dragging && !frame) frame = requestAnimationFrame(paint);
    };
    const onUp = (pointer: globalThis.PointerEvent) => {
      if (pointer.pointerId !== pointerId) return;
      updatePointer(pointer);
      const target = dragging ? hitTest() : undefined;
      stop();
      if (target) move(column, target);
    };
    const onKey = (key: KeyboardEvent) => {
      if (key.key === "Escape") {
        key.preventDefault();
        stop();
      }
    };
    handle.setPointerCapture(pointerId);
    handle.addEventListener("pointermove", onMove);
    handle.addEventListener("pointerup", onUp);
    handle.addEventListener("lostpointercapture", stop);
    window.addEventListener("keydown", onKey);
    window.addEventListener("blur", stop);
    cancel.current = stop;
  };

  return { start, marker, consumedClick };
}

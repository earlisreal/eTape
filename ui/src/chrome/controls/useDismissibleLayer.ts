import { useEffect, useLayoutEffect, useRef, type RefObject } from "react";
import { modalTracker } from "../modalTracker";

const layersByDocument = new WeakMap<Document, object[]>();
const focusable = 'button:not(:disabled), a[href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])';

/** Only the frontmost surface handles dismissal and modal keyboard focus. */
export function useDismissibleLayer(
  ref: RefObject<HTMLElement | null>, onClose: () => void,
  { enabled = true, modal = false, anchor = null, dismissible = true }: {
    enabled?: boolean; modal?: boolean; anchor?: HTMLElement | null; dismissible?: boolean;
  } = {},
): void {
  const close = useRef(onClose);
  const canDismiss = useRef(dismissible);
  useLayoutEffect(() => { close.current = onClose; canDismiss.current = dismissible; });

  useEffect(() => {
    if (!enabled) return;
    const owner = anchor?.ownerDocument ?? ref.current?.ownerDocument ?? document;
    const view = owner.defaultView;
    if (!view) return;
    let layers = layersByDocument.get(owner);
    if (!layers) {
      layers = [];
      layersByDocument.set(owner, layers);
    }
    const layer = {};
    layers.push(layer);
    modalTracker.setOpen(true);
    const previous = owner.activeElement as HTMLElement | null;
    const isTop = () => layers.at(-1) === layer;
    const controls = () => Array.from(ref.current?.querySelectorAll<HTMLElement>(focusable) ?? [])
      .filter((el) => !el.closest('[hidden], [inert], [aria-hidden="true"]') && view.getComputedStyle(el).display !== "none" && view.getComputedStyle(el).visibility !== "hidden");
    if (modal && !ref.current?.contains(owner.activeElement)) (controls()[0] ?? ref.current)?.focus();

    const onKey = (event: KeyboardEvent) => {
      if (!isTop() || event.defaultPrevented) return;
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopImmediatePropagation();
        if (canDismiss.current) {
          close.current();
          if (!modal) (anchor ?? previous)?.focus?.();
        }
      }
      if (modal && event.key === "Tab") {
        const items = controls();
        const first = items[0] ?? ref.current;
        const last = items.at(-1) ?? ref.current;
        if (!ref.current?.contains(owner.activeElement) || owner.activeElement === ref.current
          || event.shiftKey && owner.activeElement === first || !event.shiftKey && owner.activeElement === last) {
          event.preventDefault();
          (event.shiftKey ? last : first)?.focus();
        }
      }
    };
    const onOutside = (event: Event) => {
      const target = event.target as Node | null;
      if (!modal && isTop() && canDismiss.current && target
        && !ref.current?.contains(target) && !anchor?.contains(target)) close.current();
    };
    view.addEventListener("keydown", onKey);
    owner.addEventListener("mousedown", onOutside, true);
    owner.addEventListener("touchstart", onOutside, true);
    return () => {
      const wasTop = isTop();
      layers.splice(layers.indexOf(layer), 1);
      modalTracker.setOpen(false);
      view.removeEventListener("keydown", onKey);
      owner.removeEventListener("mousedown", onOutside, true);
      owner.removeEventListener("touchstart", onOutside, true);
      if (modal && wasTop && previous?.isConnected) previous.focus?.();
    };
  }, [ref, enabled, modal, anchor]);
}

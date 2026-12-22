// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { ACTIVATABLE_CONTROL } from "./keyboard";

// Radix stamps open dialogs (Modal, Drawer, ModalDrawer, …) with this
// attribute pair. Keep the selector here — it is an implementation detail of
// Radix that must not be hand-written at call sites.
const OPEN_DIALOG_SELECTOR = '[role="dialog"][data-state="open"]';

export function hasOpenDialog(): boolean {
  return document.querySelector(OPEN_DIALOG_SELECTOR) !== null;
}

function openDialogs(): Element[] {
  return Array.from(document.querySelectorAll(OPEN_DIALOG_SELECTOR));
}

// Popover content (a combobox, a date picker) is a `role="dialog"` too.
const POPOVER_SELECTOR = "[data-radix-popper-content-wrapper]";

export function openModalDialogs(): Element[] {
  return openDialogs().filter((dialog) => !dialog.closest(POPOVER_SELECTOR));
}

/**
 * Dialog layers are not uniform (BottomSheetContent is z-[70], Modal/Drawer
 * are z-50), so DOM order alone can pick a covered dialog. Highest computed
 * z-index wins; later-mounted wins ties (portals append in stacking order).
 */
export function topmostOpenDialog(): Element | null {
  let topmost: Element | null = null;
  let topmostZ = Number.NEGATIVE_INFINITY;
  for (const dialog of openDialogs()) {
    const z = Number.parseInt(getComputedStyle(dialog).zIndex, 10) || 0;
    if (z >= topmostZ) {
      topmost = dialog;
      topmostZ = z;
    }
  }
  return topmost;
}

/**
 * True when the element sits inside the dialog currently on top — a button in
 * an outer dialog covered by a nested one does NOT qualify, so its shortcut
 * stays quiet.
 */
export function isInsideTopmostDialog(element: Element | null): boolean {
  if (!element) return false;
  return topmostOpenDialog()?.contains(element) ?? false;
}

// Layers a control can sit in that close and take it away: a control focused
// in one never gets focus back after a dialog.
const FOCUS_LAYERS =
  '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"], [data-radix-popper-content-wrapper]';

let lastPageFocus: HTMLElement | null = null;
let trackingPageFocus = false;

/**
 * Remember the last control focused on the page itself — outside any dialog,
 * menu or popover — so focus can go back to it when a dialog closes. Install
 * early (RouteAnnouncer at the app root); calling it again is a no-op.
 */
export function trackPageFocus() {
  if (trackingPageFocus || typeof document === "undefined") return;
  trackingPageFocus = true;
  document.addEventListener("focusin", (event) => {
    const target = event.target;
    if (
      target instanceof HTMLElement &&
      target !== document.body &&
      !target.closest(FOCUS_LAYERS)
    ) {
      lastPageFocus = target;
    }
  });
  // A menu trigger clicked with the mouse never takes focus (Radix prevents
  // it on pointerdown), so a dialog opened from its menu had nothing to return
  // to. Remember the control that was pressed as well.
  document.addEventListener(
    "pointerdown",
    (event) => {
      const target =
        event.target instanceof Element
          ? event.target.closest<HTMLElement>(
              'button, a[href], [role="button"], [role="menuitem"]'
            )
          : null;
      if (target && !target.closest(FOCUS_LAYERS)) lastPageFocus = target;
    },
    true
  );
}

/**
 * The control a dialog should hand focus back to: the last page control
 * focused, or — when its row re-rendered and replaced it — the link to the
 * same place.
 */
export function pageFocusReturnTarget(): HTMLElement | null {
  const element = lastPageFocus;
  if (!element) return null;
  if (element.isConnected) return element;
  const href = element.getAttribute("href");
  if (href) {
    return document.querySelector<HTMLElement>(`a[href="${CSS.escape(href)}"]`);
  }
  // A route dialog (delete confirm) closing re-renders the list and replaces
  // the row's button: find the control with the same name instead.
  // Only a name no other control shares: a generic one ("Action Menu" on
  // every row) would send focus to another row, where Enter acts on the
  // wrong record.
  const label = element.getAttribute("aria-label");
  if (label) {
    const matches = document.querySelectorAll<HTMLElement>(
      `${element.tagName.toLowerCase()}[aria-label="${CSS.escape(label)}"]`
    );
    return matches.length === 1 ? (matches[0] ?? null) : null;
  }
  return null;
}

/**
 * After a dialog closes: if focus fell to the page body — the control that
 * opened it was a menu item, or was replaced — send it back to the page
 * control focused last. Returns whether it moved focus.
 */
export function restoreLostFocus(): boolean {
  const active = document.activeElement;
  if (active && active !== document.body) return false;
  if (hasOpenDialog()) return false;
  const target = pageFocusReturnTarget();
  if (!target) return false;
  target.focus({ preventScroll: true });
  return document.activeElement === target;
}

/**
 * A dialog content's `onCloseAutoFocus`: runs the caller's handler, lets
 * Radix return focus, then restores it to the page if that left it on body.
 */
export function returnFocusOnClose(handler?: (event: Event) => void) {
  return (event: Event) => {
    handler?.(event);
    if (event.defaultPrevented) return;
    // A route dialog closes by navigating: it may still be in the page on the
    // next frame, and the list behind it re-renders after. Keep trying briefly.
    let tries = 0;
    const attempt = () => {
      // A test's page can go away between two tries.
      if (typeof document === "undefined") return;
      if (restoreLostFocus()) return;
      const active = document.activeElement;
      const lost = !active || active === document.body;
      if (lost && ++tries < 10) setTimeout(attempt, 80);
    };
    requestAnimationFrame(attempt);
  };
}

/**
 * A dialog content's `onInteractOutside`: keeps the dialog open when the
 * interaction is on a toast (closing one, or expanding the stack), then runs
 * the caller's handler for anything else. Toasts sit outside every dialog,
 * so without it closing a toast also closes the form under it.
 */
export function keepOpenOnToast<E extends Event>(handler?: (event: E) => void) {
  return (event: E) => {
    const target = event.target;
    if (target instanceof Element && target.closest("[data-sonner-toaster]")) {
      event.preventDefault();
      return;
    }
    handler?.(event);
  };
}

const SHEET_DRAG_HANDLE = "[data-sheet-grabber], [data-bottom-sheet-header]";
// Anything in a header that takes a press or a drag of its own: what Enter
// or Space activates, and the fields and sliders that do not.
const SHEET_HEADER_CONTROL = [
  ACTIVATABLE_CONTROL,
  "input",
  "textarea",
  "label",
  '[contenteditable]:not([contenteditable="false"])',
  '[tabindex]:not([tabindex="-1"])',
  '[role="slider"]',
  '[role="combobox"]'
].join(", ");

// A control between the press and the handle; one around the whole header
// (a sheet inside a `label`) does not count.
function isControlInHandle(target: Element, handle: Element) {
  const control = target.closest(SHEET_HEADER_CONTROL);
  return control !== null && handle.contains(control);
}

/**
 * Whether a press on `target` starts dragging `sheet` down: it is on the
 * sheet's grabber or header (a sheet's, a modal's or a drawer's on a phone),
 * not on a control in that header, and in this sheet. React passes a press up
 * through portals, so a sheet opened from this one (a dialog in account
 * settings) reaches this sheet's handler too.
 */
export function startsSheetDrag(
  target: EventTarget | null,
  sheet: Element
): boolean {
  if (!(target instanceof Element)) return false;
  const handle = target.closest(SHEET_DRAG_HANDLE);
  return (
    handle !== null &&
    // Not a sheet opened from this one (`handle` is in that sheet).
    sheet.contains(handle) &&
    !isControlInHandle(target, handle)
  );
}

type OutsideHandler = (
  event: CustomEvent<{ originalEvent: PointerEvent }>
) => void;

/**
 * Whether the dialog refuses to close when its sheet is dragged down. A drag
 * dismisses it as a press outside does, so it asks the same handlers, with
 * the event Radix gives them, and a dialog that keeps itself open on an
 * outside press (an editor with a draft) springs back instead of closing.
 * The event is dispatched on `target`, as Radix's is, for handlers that read
 * where it happened.
 */
export function refusesDragDismiss(
  target: Element,
  originalEvent: PointerEvent,
  handlers: (OutsideHandler | undefined)[]
): boolean {
  const event = new CustomEvent("dismissableLayer.pointerDownOutside", {
    cancelable: true,
    detail: { originalEvent }
  });
  target.addEventListener(
    event.type,
    () => {
      for (const handler of handlers) handler?.(event);
    },
    { once: true }
  );
  target.dispatchEvent(event);
  return event.defaultPrevented;
}

function whenDialogRemoved(dialog: Element, timeoutMs = 500): Promise<void> {
  return new Promise((resolve) => {
    if (!dialog.isConnected) {
      resolve();
      return;
    }
    const observer = new MutationObserver(() => {
      if (!dialog.isConnected) done();
    });
    const timer = setTimeout(done, timeoutMs);
    function done() {
      observer.disconnect();
      clearTimeout(timer);
      resolve();
    }
    observer.observe(document.body, { childList: true, subtree: true });
  });
}

/**
 * Runs `callback` once the dialog that is closing now has left the page.
 * Radix gives focus back when it goes, so a control focused before then (a
 * combobox reopened after a create modal) would lose it.
 */
export function afterDialogCloses(callback: () => void) {
  // The one closing is the modal or drawer mounted last: portals append to
  // the page in the order they open, whatever their z-index.
  const dialog = openModalDialogs().at(-1);
  if (dialog) void whenDialogRemoved(dialog).then(callback);
  else callback();
}

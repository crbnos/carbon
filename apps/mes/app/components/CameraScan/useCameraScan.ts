// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { useHydrated } from "@carbon/react";
import { useSyncExternalStore } from "react";

type ScanField = HTMLInputElement | HTMLTextAreaElement;

/** An open camera scan: the field its code is typed into, or none for the page. */
type CameraScanRequest = { field: ScanField | null };

// One scanner for the page, opened from any button: the button may sit in a
// sheet or a dialog that closes before the code is read.
let request: CameraScanRequest | null = null;
const listeners = new Set<() => void>();

function setRequest(next: CameraScanRequest | null) {
  request = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Opens the camera scanner. A code it reads goes to `field`, or to the page. */
export function openCameraScan(field: ScanField | null = null) {
  setRequest({ field });
}

/** Closes the camera scanner, which turns the camera off. */
export function closeCameraScan() {
  setRequest(null);
}

/** The open scan, or null while the scanner is closed. */
export function useCameraScanRequest(): CameraScanRequest | null {
  return useSyncExternalStore(
    subscribe,
    () => request,
    () => null
  );
}

function cameraScanAvailable(): boolean {
  return (
    window.isSecureContext &&
    typeof navigator.mediaDevices?.getUserMedia === "function"
  );
}

/**
 * Whether this browser can open a camera in the page: served over HTTPS, with
 * the camera API. False on the server, so a scan button appears after
 * hydration and never mismatches the server's markup.
 */
export function useCameraScanAvailable(): boolean {
  return useHydrated() && cameraScanAvailable();
}

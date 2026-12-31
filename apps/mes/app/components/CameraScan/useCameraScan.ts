// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { getLogger } from "@carbon/logger";
import { useSyncExternalStore } from "react";

const log = getLogger("mes", "camera-scan");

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

// Per device, not per person or company: whether a tablet needs its camera for
// scanning depends on whether it has a hand-held scanner.
const ENABLED_KEY = "mes:camera-scanning";

// Undefined until first read. Kept here too, so the switch still works for the
// visit when the browser refuses to store it.
let enabled: boolean | undefined;
const enabledListeners = new Set<() => void>();

function readEnabled(): boolean {
  if (enabled === undefined) {
    try {
      enabled = window.localStorage.getItem(ENABLED_KEY) === "true";
    } catch {
      enabled = false;
    }
  }
  return enabled;
}

function notifyEnabled() {
  for (const listener of enabledListeners) listener();
}

// Switched in another tab of this device.
function onStorage(event: StorageEvent) {
  if (event.key !== ENABLED_KEY && event.key !== null) return;
  enabled = undefined;
  notifyEnabled();
}

function subscribeEnabled(listener: () => void) {
  if (!enabledListeners.size) window.addEventListener("storage", onStorage);
  enabledListeners.add(listener);
  return () => {
    enabledListeners.delete(listener);
    if (!enabledListeners.size)
      window.removeEventListener("storage", onStorage);
  };
}

/** Turns camera scanning on or off on this device. */
export function setCameraScanEnabled(next: boolean) {
  enabled = next;
  try {
    window.localStorage.setItem(ENABLED_KEY, String(next));
  } catch (error) {
    log.warning("Could not store the camera scanning switch", { error });
  }
  notifyEnabled();
}

/**
 * Whether this device shows its camera scan buttons: someone turned Camera
 * Scanning on here, and the browser can open a camera (HTTPS, with the camera
 * API). Off until then. False on the server, so a button appears after
 * hydration and never mismatches the server's markup.
 */
export function useCameraScanEnabled(): boolean {
  return useSyncExternalStore(
    subscribeEnabled,
    () => cameraScanAvailable() && readEnabled(),
    () => false
  );
}

let hasCamera = false;

function subscribeCameras(listener: () => void) {
  const media = cameraScanAvailable() ? navigator.mediaDevices : null;
  // Lists the cameras without asking to use one.
  const check = () =>
    media?.enumerateDevices().then(
      (devices) => {
        hasCamera = devices.some((device) => device.kind === "videoinput");
        listener();
      },
      (error: unknown) => log.warning("Could not list the cameras", { error })
    );
  void check();
  media?.addEventListener("devicechange", check);
  return () => media?.removeEventListener("devicechange", check);
}

/**
 * Whether to offer the Camera Scanning switch: the browser reports a camera,
 * or scanning is already on, so it can always be turned off.
 */
export function useCameraScanOffered(): boolean {
  const camera = useSyncExternalStore(
    subscribeCameras,
    () => hasCamera,
    () => false
  );
  return useCameraScanEnabled() || camera;
}

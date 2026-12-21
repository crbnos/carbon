// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { getLogger } from "@carbon/logger";
import {
  afterDialogCloses,
  Button,
  Modal,
  ModalBody,
  ModalContent,
  ModalDescription,
  ModalFooter,
  ModalHeader,
  ModalTitle,
  Spinner,
  submitScan
} from "@carbon/react";
import { Trans } from "@lingui/react/macro";
import type { RefObject } from "react";
import { useEffect, useRef, useState } from "react";
import { LuRefreshCw } from "react-icons/lu";
import { useCameraStream } from "#/hooks/useCameraStream";
import type { ReadBarcode } from "#/utils/barcode";
import { createBarcodeReader, RETICLE_INSET } from "#/utils/barcode";
import type { CameraStatus } from "#/utils/camera";
import { closeCameraScan, useCameraScanRequest } from "./useCameraScan";

const log = getLogger("mes", "camera-scan");

// Long enough to leave the tablet's CPU for the page, short enough that a
// label held still is read before the operator notices a wait.
const SCAN_INTERVAL_MS = 150;

// The drawn frame and the area the reader decodes share one inset.
const RETICLE_STYLE = { inset: `${RETICLE_INSET * 100}%` };

// One reader per page load: the WebAssembly fallback is loaded once. A
// failed load is forgotten, so Try again loads it again.
let readerPromise: Promise<ReadBarcode> | null = null;
function loadBarcodeReader(): Promise<ReadBarcode> {
  readerPromise ??= createBarcodeReader().catch((error: unknown) => {
    readerPromise = null;
    throw error;
  });
  return readerPromise;
}

type ReaderState = { read: ReadBarcode | null; failed: boolean };

/** The code reader, loaded when the scanner opens and again on each attempt. */
function useBarcodeReader(attempt: number): ReaderState {
  const [state, setState] = useState<ReaderState>({
    read: null,
    failed: false
  });
  useEffect(() => {
    let cancelled = false;
    loadBarcodeReader().then(
      (read) => {
        if (!cancelled) setState({ read, failed: false });
      },
      (error: unknown) => {
        log.warning("Could not load the barcode reader", { attempt, error });
        if (!cancelled) setState({ read: null, failed: true });
      }
    );
    return () => {
      cancelled = true;
    };
  }, [attempt]);
  return state;
}

/**
 * Reads the video's frames until exactly one code is inside the reticle, then
 * calls `onDetect` once with its text. Runs only while `read` is set (the
 * scanner is open, the camera live and the reader loaded). Returns whether
 * the last frame read held more than one code.
 */
function useDecodeLoop(
  video: RefObject<HTMLVideoElement | null>,
  read: ReadBarcode | null,
  onDetect: (text: string) => void
): boolean {
  const [crowded, setCrowded] = useState(false);
  const onDetectRef = useRef(onDetect);
  useEffect(() => {
    onDetectRef.current = onDetect;
  });

  useEffect(() => {
    if (!read) return;
    let stopped = false;
    let warned = false;
    let shown = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const showCrowded = (next: boolean) => {
      if (next === shown) return;
      shown = next;
      setCrowded(next);
    };
    const tick = async () => {
      let texts: string[] = [];
      try {
        texts = video.current ? await read(video.current) : [];
      } catch (error) {
        // A frame the reader refuses (the video between sizes) is skipped;
        // the next one is read. Logged once, not for every frame.
        if (!warned) log.warning("Could not read a camera frame", { error });
        warned = true;
      }
      if (stopped) return;
      // A traveler prints its Setup, Labor, Machine and Complete codes side
      // by side, and a start or end link writes: with two in view, which one
      // the operator meant is unknown, so neither is acted on.
      showCrowded(texts.length > 1);
      const [text] = texts;
      if (texts.length === 1 && text) {
        stopped = true;
        onDetectRef.current(text);
        return;
      }
      timer = setTimeout(tick, SCAN_INTERVAL_MS);
    };
    void tick();
    return () => {
      stopped = true;
      clearTimeout(timer);
      showCrowded(false);
    };
  }, [read, video]);

  return crowded;
}

const RETRYABLE: CameraStatus[] = [
  "denied",
  "busy",
  "unavailable",
  "unresponsive"
];

function CameraScannerBody({
  active,
  onDetect
}: {
  /**
   * False once the scanner is closing: the content stays for the exit
   * animation, and reads nothing more.
   */
  active: boolean;
  onDetect: (text: string) => void;
}) {
  const [attempt, setAttempt] = useState(0);
  const { videoRef, videoElement, status } = useCameraStream();
  const reader = useBarcodeReader(attempt);
  const live = status === "live";
  const crowded = useDecodeLoop(
    videoElement,
    active && live ? reader.read : null,
    onDetect
  );
  const canRetry = reader.failed || RETRYABLE.includes(status);

  return (
    <>
      <ModalHeader>
        <ModalTitle>
          <Trans>Scan a code</Trans>
        </ModalTitle>
        <ModalDescription>
          <Trans>Hold the label inside the frame.</Trans>
        </ModalDescription>
      </ModalHeader>
      <ModalBody>
        <div className="relative flex aspect-[4/3] max-h-[60dvh] w-full items-center justify-center overflow-hidden rounded-lg bg-black">
          <video
            key={attempt}
            ref={videoRef}
            autoPlay
            muted
            playsInline
            className={
              live ? "size-full object-cover" : "invisible absolute size-full"
            }
          />
          {live && !reader.failed && (
            <div
              aria-hidden
              style={RETICLE_STYLE}
              // The shade outside it shows the frame on white paper, where a
              // white line alone disappears.
              className="pointer-events-none absolute rounded-xl border-2 border-white shadow-[0_0_0_100vmax_rgb(0_0_0/0.45)]"
            />
          )}
          {crowded && (
            <p
              role="status"
              className="absolute inset-x-4 bottom-4 rounded-lg bg-black/70 px-3 py-2 text-center text-sm text-white"
            >
              <Trans>
                More than one code is in the frame. Hold one code inside it.
              </Trans>
            </p>
          )}
          {!reader.failed &&
            (status === "starting" || (live && !reader.read)) && (
              <div
                role="status"
                className="absolute flex flex-col items-center gap-2 text-sm text-white/80"
              >
                <Spinner size={24} aria-hidden />
                {status === "starting" ? (
                  <Trans>Starting camera</Trans>
                ) : (
                  <Trans>Loading the code reader</Trans>
                )}
              </div>
            )}
          {(reader.failed || (status !== "starting" && !live)) && (
            <div
              role="alert"
              className="absolute flex max-w-sm flex-col items-center gap-3 p-4 text-center text-white"
            >
              <p>
                {status === "denied" ? (
                  <Trans>
                    The browser blocked the camera. Allow camera access in the
                    browser or device settings and try again.
                  </Trans>
                ) : status === "busy" ? (
                  <Trans>
                    Another app is using the camera. Close it and try again.
                  </Trans>
                ) : status === "unresponsive" ? (
                  <Trans>The camera is not sending a picture. Try again.</Trans>
                ) : status === "unsupported" ? (
                  <Trans>
                    This page cannot use the camera. It must be served over
                    HTTPS.
                  </Trans>
                ) : status === "unavailable" ? (
                  <Trans>No camera was found.</Trans>
                ) : (
                  <Trans>
                    The code reader could not load. Check the connection and try
                    again.
                  </Trans>
                )}
              </p>
              {canRetry && (
                <Button
                  variant="secondary"
                  size="lg"
                  leftIcon={<LuRefreshCw />}
                  onClick={() => setAttempt((n) => n + 1)}
                >
                  <Trans>Try again</Trans>
                </Button>
              )}
            </div>
          )}
        </div>
      </ModalBody>
      <ModalFooter>
        <Button variant="secondary" size="lg" onClick={closeCameraScan}>
          <Trans>Cancel</Trans>
        </Button>
      </ModalFooter>
    </>
  );
}

/**
 * Closes the scanner, which turns the camera off, when nobody can be
 * scanning: the tab is hidden (another app, the tablet asleep) or the
 * session is locked.
 */
function useCloseWhenUnattended(open: boolean, locked: boolean) {
  useEffect(() => {
    if (open && locked) closeCameraScan();
  }, [open, locked]);

  useEffect(() => {
    if (!open) return;
    const closeWhenHidden = () => {
      if (document.visibilityState === "hidden") closeCameraScan();
    };
    document.addEventListener("visibilitychange", closeWhenHidden);
    return () => {
      document.removeEventListener("visibilitychange", closeWhenHidden);
    };
  }, [open]);
}

/**
 * The camera scanner, rendered once in the MES shell and opened with
 * `openCameraScan`. A code it reads is handled as a hand-held scanner's scan
 * of it would be (`submitScan`): on the page, or typed into the field the
 * scan was opened from.
 */
export function CameraScanHost({
  locked
}: {
  /** The session is locked: the scanner closes and the camera turns off. */
  locked: boolean;
}) {
  const request = useCameraScanRequest();
  const open = request !== null;
  useCloseWhenUnattended(open, locked);

  const detect = (text: string) => {
    const field = request?.field ?? null;
    // Handled once the scanner has left the page, so a handler that leaves
    // scans to an open dialog does not count the scanner as one, and focus
    // stays in the field, as after a scanner types into it. Registered
    // before closing, while the scanner is still the open dialog it waits on.
    afterDialogCloses(() => {
      if (field?.isConnected) field.focus();
      submitScan(text, field ? { field } : {});
    });
    closeCameraScan();
  };

  return (
    <Modal
      open={open}
      onOpenChange={(next) => {
        if (!next) closeCameraScan();
      }}
    >
      <ModalContent size="xlarge">
        <CameraScannerBody active={open} onDetect={detect} />
      </ModalContent>
    </Modal>
  );
}

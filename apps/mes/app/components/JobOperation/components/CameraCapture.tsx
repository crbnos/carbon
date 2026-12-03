// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  Button,
  Modal,
  ModalBody,
  ModalContent,
  ModalFooter,
  ModalHeader,
  ModalTitle,
  Spinner,
  toast
} from "@carbon/react";
import { Trans, useLingui } from "@lingui/react/macro";
import type { RefObject } from "react";
import { useCallback, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { LuCamera, LuImage, LuRefreshCw } from "react-icons/lu";

type CameraStatus =
  | "starting"
  | "live"
  // The operator or the browser said no; they can allow it and try again.
  | "denied"
  // Another app holds the camera.
  | "busy"
  // No camera, or it went away (unplugged, privacy switch).
  | "unavailable"
  // The page may not use a camera at all (not HTTPS, or a permissions policy).
  | "unsupported";

const CONSTRAINTS: MediaStreamConstraints = {
  audio: false,
  // A tablet's rear camera where it has one; the best a webcam offers.
  video: {
    facingMode: { ideal: "environment" },
    width: { ideal: 3840 },
    height: { ideal: 2160 }
  }
};

function statusForError(error: unknown): CameraStatus {
  if (!(error instanceof DOMException)) return "unavailable";
  switch (error.name) {
    case "NotAllowedError":
      return "denied";
    case "SecurityError":
      return "unsupported";
    case "NotReadableError":
    case "AbortError":
      return "busy";
    default:
      return "unavailable";
  }
}

/**
 * The webcam, for as long as the returned ref's video element is mounted.
 * The stream starts when the element mounts and stops when it unmounts, so a
 * window that closes, or a parent that unmounts, never leaves the camera on.
 * Remount the element (a new `key`) to ask again.
 */
function useCameraStream(shutter: RefObject<HTMLButtonElement>) {
  const [status, setStatus] = useState<CameraStatus>("starting");
  const videoElement = useRef<HTMLVideoElement | null>(null);
  const stopRef = useRef<(() => void) | null>(null);

  const videoRef = useCallback(
    (video: HTMLVideoElement | null) => {
      stopRef.current?.();
      stopRef.current = null;
      videoElement.current = video;
      if (!video) return;

      if (typeof navigator.mediaDevices?.getUserMedia !== "function") {
        setStatus("unsupported");
        return;
      }

      let stream: MediaStream | null = null;
      let stopped = false;
      stopRef.current = () => {
        stopped = true;
        for (const track of stream?.getTracks() ?? []) track.stop();
        video.srcObject = null;
      };

      setStatus("starting");
      navigator.mediaDevices
        .getUserMedia(CONSTRAINTS)
        .then((s) => {
          stream = s;
          // Closed while the browser asked for permission.
          if (stopped) {
            for (const track of s.getTracks()) track.stop();
            return;
          }
          for (const track of s.getVideoTracks()) {
            track.addEventListener("ended", () => {
              if (!stopped) setStatus("unavailable");
            });
          }
          // Live once there is a frame to take, not when the stream opens.
          // The shutter was disabled when the window placed focus, so focus
          // it now: Enter takes the photo.
          video.addEventListener(
            "loadeddata",
            () => {
              if (stopped) return;
              flushSync(() => setStatus("live"));
              shutter.current?.focus();
            },
            { once: true }
          );
          video.srcObject = s;
        })
        .catch((error: unknown) => {
          if (!stopped) setStatus(statusForError(error));
        });
    },
    [shutter]
  );

  const takeFrame = async () => {
    const video = videoElement.current;
    const live = (video?.srcObject as MediaStream | null)
      ?.getVideoTracks()
      .some((track) => track.readyState === "live");
    return video && live ? grabFrame(video) : null;
  };

  return { videoRef, status, takeFrame };
}

/** One frame of the video, as a full-size JPEG. */
function grabFrame(video: HTMLVideoElement): Promise<File | null> {
  const canvas = document.createElement("canvas");
  canvas.width = video.videoWidth;
  canvas.height = video.videoHeight;
  const context = canvas.getContext("2d");
  if (!context || canvas.width === 0) return Promise.resolve(null);
  context.drawImage(video, 0, 0);
  return new Promise((resolve) =>
    canvas.toBlob(
      (blob) =>
        resolve(
          blob
            ? new File([blob], `photo-${Date.now()}.jpg`, {
                type: "image/jpeg"
              })
            : null
        ),
      "image/jpeg",
      0.92
    )
  );
}

type Props = {
  title: string;
  onCapture: (file: File) => void;
  /** Opens the file picker, for an operator with no camera. */
  onChooseFile: () => void;
  onClose: () => void;
};

/**
 * Take photo on a desktop: the webcam's live view and a shutter. Render it
 * only while it is open; unmounting it turns the camera off.
 */
export function CameraCapture({
  title,
  onCapture,
  onChooseFile,
  onClose
}: Props) {
  const { t } = useLingui();
  const shutter = useRef<HTMLButtonElement>(null);
  const { videoRef, status, takeFrame } = useCameraStream(shutter);
  const [attempt, setAttempt] = useState(0);
  // A ref, not only state: a double click lands before a re-render.
  const capturingRef = useRef(false);
  const [capturing, setCapturing] = useState(false);

  const capture = async () => {
    if (status !== "live" || capturingRef.current) return;
    capturingRef.current = true;
    setCapturing(true);
    const file = await takeFrame();
    if (file) {
      onCapture(file);
      return;
    }
    capturingRef.current = false;
    setCapturing(false);
    toast.error(t`Could not take the photo`);
  };

  const canRetry =
    status === "denied" || status === "busy" || status === "unavailable";

  return (
    <Modal open onOpenChange={(open) => !open && onClose()}>
      <ModalContent size="xlarge">
        <ModalHeader>
          <ModalTitle>{title}</ModalTitle>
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
                status === "live"
                  ? "size-full object-contain"
                  : "invisible absolute size-full"
              }
            />
            {status === "starting" && (
              <div
                role="status"
                className="flex flex-col items-center gap-2 text-sm text-white/80"
              >
                <Spinner size={24} aria-hidden />
                <Trans>Starting camera</Trans>
              </div>
            )}
            {status !== "starting" && status !== "live" && (
              <div
                role="alert"
                className="flex max-w-sm flex-col items-center gap-3 p-4 text-center text-white"
              >
                <p>
                  {status === "denied" ? (
                    <Trans>
                      The browser blocked the camera. Allow camera access in the
                      address bar and try again, or choose a file instead.
                    </Trans>
                  ) : status === "busy" ? (
                    <Trans>
                      Another app is using the camera. Close it and try again,
                      or choose a file instead.
                    </Trans>
                  ) : status === "unsupported" ? (
                    <Trans>
                      This page cannot use the camera. It must be served over
                      HTTPS. Choose a file instead.
                    </Trans>
                  ) : (
                    <Trans>No camera was found. Choose a file instead.</Trans>
                  )}
                </p>
                {canRetry && (
                  <Button
                    variant="secondary"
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
          <Button
            variant="secondary"
            size="lg"
            leftIcon={<LuImage />}
            onClick={onChooseFile}
          >
            <Trans>Choose file</Trans>
          </Button>
          <Button
            ref={shutter}
            size="lg"
            leftIcon={<LuCamera />}
            onClick={capture}
            isDisabled={status !== "live" || capturing}
          >
            <Trans>Take photo</Trans>
          </Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}

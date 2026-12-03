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
  Spinner
} from "@carbon/react";
import { Trans } from "@lingui/react/macro";
import { useCallback, useRef, useState } from "react";
import { LuCamera, LuImage } from "react-icons/lu";

type CameraStatus = "starting" | "live" | "denied" | "unavailable";

const CONSTRAINTS: MediaStreamConstraints = {
  audio: false,
  // A tablet's rear camera where it has one; the best a webcam offers.
  video: {
    facingMode: { ideal: "environment" },
    width: { ideal: 3840 },
    height: { ideal: 2160 }
  }
};

/**
 * The webcam, for as long as the returned ref's video element is mounted.
 * The stream starts when the element mounts and stops when it unmounts, so a
 * window that closes, or a parent that unmounts, never leaves the camera on.
 */
function useCameraStream() {
  const [status, setStatus] = useState<CameraStatus>("starting");
  const videoElement = useRef<HTMLVideoElement | null>(null);
  const stopRef = useRef<(() => void) | null>(null);

  const videoRef = useCallback((video: HTMLVideoElement | null) => {
    stopRef.current?.();
    stopRef.current = null;
    videoElement.current = video;
    if (!video) return;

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
        // Live once there is a frame to take, not when the stream opens.
        video.addEventListener("loadeddata", () => setStatus("live"), {
          once: true
        });
        video.srcObject = s;
      })
      .catch((error: unknown) => {
        if (stopped) return;
        const denied =
          error instanceof DOMException &&
          (error.name === "NotAllowedError" || error.name === "SecurityError");
        setStatus(denied ? "denied" : "unavailable");
      });
  }, []);

  const takeFrame = () =>
    videoElement.current ? grabFrame(videoElement.current) : null;

  return { videoRef, status, takeFrame };
}

/** One frame of the video, as a full-size JPEG. */
function grabFrame(video: HTMLVideoElement): Promise<File | null> {
  const canvas = document.createElement("canvas");
  canvas.width = video.videoWidth;
  canvas.height = video.videoHeight;
  canvas.getContext("2d")?.drawImage(video, 0, 0);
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
  const { videoRef, status, takeFrame } = useCameraStream();

  const capture = async () => {
    if (status !== "live") return;
    const file = await takeFrame();
    if (file) onCapture(file);
  };

  return (
    <Modal open onOpenChange={(open) => !open && onClose()}>
      <ModalContent size="xlarge">
        <ModalHeader>
          <ModalTitle>{title}</ModalTitle>
        </ModalHeader>
        <ModalBody>
          <div className="relative flex aspect-[4/3] max-h-[60dvh] w-full items-center justify-center overflow-hidden rounded-lg bg-black">
            <video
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
            {(status === "denied" || status === "unavailable") && (
              <p role="alert" className="max-w-sm p-4 text-center text-white">
                {status === "denied" ? (
                  <Trans>
                    The browser blocked the camera. Allow camera access in the
                    address bar, or choose a file instead.
                  </Trans>
                ) : (
                  <Trans>No camera was found. Choose a file instead.</Trans>
                )}
              </p>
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
            size="lg"
            leftIcon={<LuCamera />}
            onClick={capture}
            isDisabled={status !== "live"}
          >
            <Trans>Take photo</Trans>
          </Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}

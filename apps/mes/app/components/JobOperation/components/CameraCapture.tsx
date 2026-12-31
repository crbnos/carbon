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
import { useRef, useState } from "react";
import { LuCamera, LuImage, LuRefreshCw } from "react-icons/lu";
import { useCameraStream } from "#/hooks/useCameraStream";
import { captureFrame } from "#/utils/camera";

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
  // The shutter was disabled when the window placed focus, so focus it once
  // the camera is live: Enter takes the photo.
  const { videoRef, videoElement, status } = useCameraStream(() =>
    shutter.current?.focus()
  );
  const [attempt, setAttempt] = useState(0);
  // A ref, not only state: a double click lands before a re-render.
  const capturingRef = useRef(false);
  const [capturing, setCapturing] = useState(false);

  const capture = async () => {
    if (status !== "live" || capturingRef.current) return;
    capturingRef.current = true;
    setCapturing(true);
    const file = videoElement.current
      ? await captureFrame(videoElement.current)
      : null;
    if (file) {
      onCapture(file);
      return;
    }
    capturingRef.current = false;
    setCapturing(false);
    toast.error(t`Could not take the photo`);
  };

  const canRetry =
    status === "denied" ||
    status === "busy" ||
    status === "unavailable" ||
    status === "unresponsive";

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
                  ) : status === "unresponsive" ? (
                    <Trans>
                      The camera is not sending a picture. Unplug it, plug it
                      back in and try again, or choose a file instead.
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

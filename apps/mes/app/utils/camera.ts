// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

type CameraNavigator = Pick<Navigator, "userAgent" | "maxTouchPoints"> & {
  userAgentData?: { platform: string };
};

/**
 * How Take photo reaches a camera. iOS, iPadOS and Android open their camera
 * app from `<input capture>`. Desktop browsers ignore `capture` and open the
 * file picker, so they use the webcam in the page, which explains when the
 * page cannot reach a camera (not served over HTTPS).
 */
export function takePhotoMode(nav: CameraNavigator): "native" | "webcam" {
  const platform = nav.userAgentData?.platform;
  if (platform) return platform === "Android" ? "native" : "webcam";
  if (/Android|iPhone|iPad|iPod/.test(nav.userAgent)) return "native";
  // iPadOS asks for desktop sites, so it says it is a Mac.
  return /Macintosh/.test(nav.userAgent) && nav.maxTouchPoints > 1
    ? "native"
    : "webcam";
}

export type CameraStatus =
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

export function statusForError(error: unknown): CameraStatus {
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
 * Plays the webcam in `video` and reports each status. Returns the function
 * that turns the camera off, safe to call at any point, even while the
 * browser is still asking for permission. `live` means a frame has arrived,
 * not only that the stream opened.
 */
export function startCamera(
  video: HTMLVideoElement,
  onStatus: (status: CameraStatus) => void,
  mediaDevices: MediaDevices | undefined = navigator.mediaDevices
): () => void {
  if (typeof mediaDevices?.getUserMedia !== "function") {
    onStatus("unsupported");
    return () => undefined;
  }

  let stream: MediaStream | null = null;
  let stopped = false;
  const report = (status: CameraStatus) => {
    if (!stopped) onStatus(status);
  };

  onStatus("starting");
  mediaDevices
    .getUserMedia(CONSTRAINTS)
    .then((s) => {
      stream = s;
      // Stopped while the browser asked for permission.
      if (stopped) {
        for (const track of s.getTracks()) track.stop();
        return;
      }
      for (const track of s.getVideoTracks()) {
        track.addEventListener("ended", () => report("unavailable"));
      }
      video.addEventListener("loadeddata", () => report("live"), {
        once: true
      });
      video.srcObject = s;
    })
    .catch((error: unknown) => report(statusForError(error)));

  return () => {
    stopped = true;
    for (const track of stream?.getTracks() ?? []) track.stop();
    video.srcObject = null;
  };
}

/**
 * The video's current frame as a full-size JPEG, or null when the camera is
 * no longer live or the browser could not encode it.
 */
export function captureFrame(video: HTMLVideoElement): Promise<File | null> {
  const live = (video.srcObject as MediaStream | null)
    ?.getVideoTracks()
    .some((track) => track.readyState === "live");
  const canvas = document.createElement("canvas");
  canvas.width = video.videoWidth;
  canvas.height = video.videoHeight;
  const context = canvas.getContext("2d");
  if (!live || !context || canvas.width === 0) return Promise.resolve(null);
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

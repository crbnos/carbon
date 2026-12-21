// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { useCallback, useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import type { CameraStatus } from "#/utils/camera";
import { startCamera } from "#/utils/camera";

/**
 * The camera, for as long as the returned ref's video element is mounted:
 * closing the window, or unmounting its parent, turns the camera off. Remount
 * the element (a new `key`) to ask again. `onLive` runs once the first frame
 * has arrived and the live status has rendered.
 */
export function useCameraStream(onLive?: () => void) {
  const [status, setStatus] = useState<CameraStatus>("starting");
  const videoElement = useRef<HTMLVideoElement | null>(null);
  const stopRef = useRef<(() => void) | null>(null);
  const onLiveRef = useRef(onLive);
  useEffect(() => {
    onLiveRef.current = onLive;
  });

  const videoRef = useCallback((video: HTMLVideoElement | null) => {
    stopRef.current?.();
    stopRef.current = null;
    videoElement.current = video;
    if (!video) return;
    stopRef.current = startCamera(video, (next) => {
      if (next !== "live") return setStatus(next);
      flushSync(() => setStatus("live"));
      onLiveRef.current?.();
    });
  }, []);

  return { videoRef, videoElement, status };
}

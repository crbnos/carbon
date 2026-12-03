// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

type CameraNavigator = Pick<
  Navigator,
  "userAgent" | "maxTouchPoints" | "mediaDevices"
> & { userAgentData?: { platform: string } };

/**
 * How Take photo reaches a camera. iOS, iPadOS and Android open their camera
 * app from `<input capture>`. Desktop browsers ignore `capture` and open the
 * file picker, so they use the webcam in the page. A page with no camera API
 * (not served over HTTPS) keeps the input.
 */
export function takePhotoMode(nav: CameraNavigator): "native" | "webcam" {
  if (typeof nav.mediaDevices?.getUserMedia !== "function") return "native";
  const platform = nav.userAgentData?.platform;
  if (platform) return platform === "Android" ? "native" : "webcam";
  if (/Android|iPhone|iPad|iPod/.test(nav.userAgent)) return "native";
  // iPadOS asks for desktop sites, so it says it is a Mac.
  return /Macintosh/.test(nav.userAgent) && nav.maxTouchPoints > 1
    ? "native"
    : "webcam";
}

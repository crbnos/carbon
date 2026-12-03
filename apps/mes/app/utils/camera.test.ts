// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { takePhotoMode } from "./camera";

const mediaDevices = {
  getUserMedia: () => Promise.reject(new Error("unused"))
} as unknown as MediaDevices;

const WINDOWS_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const IPAD_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15";
const IPHONE_UA =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";
const FIREFOX_ANDROID_UA =
  "Mozilla/5.0 (Android 14; Mobile; rv:131.0) Gecko/131.0 Firefox/131.0";

describe("takePhotoMode", () => {
  it("uses the webcam on Windows, touch screen or not", () => {
    for (const maxTouchPoints of [0, 10]) {
      expect(
        takePhotoMode({
          userAgent: WINDOWS_UA,
          maxTouchPoints,
          mediaDevices,
          userAgentData: { platform: "Windows" }
        })
      ).toBe("webcam");
    }
  });

  it("uses the webcam on a Mac with no touch screen", () => {
    expect(
      takePhotoMode({ userAgent: IPAD_UA, maxTouchPoints: 0, mediaDevices })
    ).toBe("webcam");
  });

  it("opens the camera app on Android, even a tablet asking for desktop sites", () => {
    expect(
      takePhotoMode({
        userAgent: WINDOWS_UA,
        maxTouchPoints: 5,
        mediaDevices,
        userAgentData: { platform: "Android" }
      })
    ).toBe("native");
    expect(
      takePhotoMode({
        userAgent: FIREFOX_ANDROID_UA,
        maxTouchPoints: 5,
        mediaDevices
      })
    ).toBe("native");
  });

  it("opens the camera app on an iPhone and an iPad", () => {
    expect(
      takePhotoMode({ userAgent: IPHONE_UA, maxTouchPoints: 5, mediaDevices })
    ).toBe("native");
    expect(
      takePhotoMode({ userAgent: IPAD_UA, maxTouchPoints: 5, mediaDevices })
    ).toBe("native");
  });

  it("keeps the input where the page has no camera API", () => {
    expect(
      takePhotoMode({
        userAgent: WINDOWS_UA,
        maxTouchPoints: 0,
        mediaDevices: undefined as unknown as MediaDevices,
        userAgentData: { platform: "Windows" }
      })
    ).toBe("native");
  });
});

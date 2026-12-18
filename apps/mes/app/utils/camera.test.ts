// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CameraStatus } from "./camera";
import { startCamera, statusForError, takePhotoMode } from "./camera";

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
          userAgentData: { platform: "Windows" }
        })
      ).toBe("webcam");
    }
  });

  it("uses the webcam on a Mac with no touch screen", () => {
    expect(takePhotoMode({ userAgent: IPAD_UA, maxTouchPoints: 0 })).toBe(
      "webcam"
    );
  });

  it("opens the camera app on Android", () => {
    expect(
      takePhotoMode({
        userAgent: WINDOWS_UA,
        maxTouchPoints: 5,
        userAgentData: { platform: "Android" }
      })
    ).toBe("native");
    expect(
      takePhotoMode({
        userAgent: FIREFOX_ANDROID_UA,
        maxTouchPoints: 5
      })
    ).toBe("native");
  });

  it("opens the camera app on an iPhone and an iPad", () => {
    expect(takePhotoMode({ userAgent: IPHONE_UA, maxTouchPoints: 5 })).toBe(
      "native"
    );
    expect(takePhotoMode({ userAgent: IPAD_UA, maxTouchPoints: 5 })).toBe(
      "native"
    );
  });
});

function fakeCamera() {
  const requests: {
    constraints: MediaStreamConstraints;
    track: EventTarget & { stop: ReturnType<typeof vi.fn> };
    stream: object;
    grant: () => void;
    refuse: (error: unknown) => void;
  }[] = [];
  const video = Object.assign(new EventTarget(), {
    srcObject: null as unknown
  });
  const mediaDevices = {
    getUserMedia: (constraints: MediaStreamConstraints) =>
      new Promise((resolve, reject) => {
        const track = Object.assign(new EventTarget(), { stop: vi.fn() });
        const stream = {
          getTracks: () => [track],
          getVideoTracks: () => [track]
        };
        requests.push({
          constraints,
          track,
          stream,
          grant: () => resolve(stream),
          refuse: reject
        });
      })
  } as unknown as MediaDevices;
  const statuses: CameraStatus[] = [];
  const stop = startCamera(
    video as unknown as HTMLVideoElement,
    (status) => statuses.push(status),
    mediaDevices
  );
  const latest = () => requests[requests.length - 1]!;
  return {
    requests,
    video,
    statuses,
    stop,
    settle: () => vi.advanceTimersByTimeAsync(0),
    waitForFrame: () => vi.runOnlyPendingTimersAsync(),
    grant: () => latest().grant(),
    refuse: (error: unknown) => latest().refuse(error),
    track: requests[0]!.track,
    stream: requests[0]!.stream
  };
}

describe("startCamera", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("is live once a frame arrives, not when the stream opens", async () => {
    const camera = fakeCamera();
    camera.grant();
    await camera.settle();
    expect(camera.video.srcObject).toBe(camera.stream);
    expect(camera.statuses).toEqual(["starting"]);
    camera.video.dispatchEvent(new Event("loadeddata"));
    expect(camera.statuses).toEqual(["starting", "live"]);
    await camera.waitForFrame();
    expect(camera.requests).toHaveLength(1);
    expect(camera.track.stop).not.toHaveBeenCalled();
  });

  it("asks for no more than 1080p first", () => {
    const { video } = fakeCamera().requests[0]!.constraints;
    expect(video).toMatchObject({
      width: { ideal: 1920 },
      height: { ideal: 1080 }
    });
  });

  it("opens the camera again with no resolution asked when it sends no frame", async () => {
    const camera = fakeCamera();
    camera.grant();
    await camera.settle();
    await camera.waitForFrame();
    expect(camera.track.stop).toHaveBeenCalled();
    expect(camera.requests).toHaveLength(2);
    expect(camera.requests[1]!.constraints.video).toBe(true);
    // A late frame from the stalled stream does not count.
    camera.video.dispatchEvent(new Event("loadeddata"));
    expect(camera.statuses).toEqual(["starting"]);
    camera.grant();
    await camera.settle();
    expect(camera.video.srcObject).toBe(camera.requests[1]!.stream);
    camera.video.dispatchEvent(new Event("loadeddata"));
    expect(camera.statuses).toEqual(["starting", "live"]);
  });

  it("reports a camera that sends no frame at its default resolution either", async () => {
    const camera = fakeCamera();
    camera.grant();
    await camera.settle();
    await camera.waitForFrame();
    camera.grant();
    await camera.settle();
    await camera.waitForFrame();
    expect(camera.statuses).toEqual(["starting", "unresponsive"]);
    expect(camera.requests[1]!.track.stop).toHaveBeenCalled();
    expect(camera.video.srcObject).toBeNull();
    expect(camera.requests).toHaveLength(2);
  });

  it("stops waiting for a frame when stopped", async () => {
    const camera = fakeCamera();
    camera.grant();
    await camera.settle();
    camera.stop();
    await camera.waitForFrame();
    expect(camera.requests).toHaveLength(1);
    expect(camera.statuses).toEqual(["starting"]);
  });

  it("turns the camera off when stopped during the permission prompt", async () => {
    const camera = fakeCamera();
    camera.stop();
    camera.grant();
    await camera.settle();
    expect(camera.track.stop).toHaveBeenCalled();
    expect(camera.video.srcObject).toBeNull();
    expect(camera.statuses).toEqual(["starting"]);
  });

  it("reports a camera that goes away, until it is stopped", async () => {
    const camera = fakeCamera();
    camera.grant();
    await camera.settle();
    camera.track.dispatchEvent(new Event("ended"));
    expect(camera.statuses).toEqual(["starting", "unavailable"]);
    camera.stop();
    camera.track.dispatchEvent(new Event("ended"));
    expect(camera.statuses).toEqual(["starting", "unavailable"]);
    expect(camera.video.srcObject).toBeNull();
  });

  it("reports a refusal", async () => {
    const camera = fakeCamera();
    camera.refuse(new DOMException("no", "NotAllowedError"));
    await camera.settle();
    expect(camera.statuses).toEqual(["starting", "denied"]);
  });

  it("says the page cannot use a camera when there is no camera API", () => {
    const statuses: CameraStatus[] = [];
    startCamera(
      new EventTarget() as unknown as HTMLVideoElement,
      (status) => statuses.push(status),
      undefined
    );
    expect(statuses).toEqual(["unsupported"]);
  });
});

describe("statusForError", () => {
  it.each([
    ["NotAllowedError", "denied"],
    ["SecurityError", "unsupported"],
    ["NotReadableError", "busy"],
    ["AbortError", "busy"],
    ["NotFoundError", "unavailable"],
    ["OverconstrainedError", "unavailable"]
  ])("%s is %s", (name, status) => {
    expect(statusForError(new DOMException("", name))).toBe(status);
  });

  it("treats anything else as no camera", () => {
    expect(statusForError(new Error("boom"))).toBe("unavailable");
  });
});

// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The hooks only subscribe to a store and read it, so reading it is enough.
vi.mock("react", () => ({
  useSyncExternalStore: (
    subscribe: (listener: () => void) => () => void,
    getSnapshot: () => unknown
  ) => {
    subscribe(vi.fn());
    return getSnapshot();
  }
}));

const KEY = "mes:camera-scanning";

function device({
  stored = {},
  devices = ["videoinput"],
  secure = true,
  refusesStorage = false
}: {
  stored?: Record<string, string>;
  devices?: string[];
  secure?: boolean;
  refusesStorage?: boolean;
} = {}) {
  const events = new EventTarget();
  vi.stubGlobal("window", {
    isSecureContext: secure,
    addEventListener: events.addEventListener.bind(events),
    removeEventListener: events.removeEventListener.bind(events),
    localStorage: {
      getItem: (key: string) => stored[key] ?? null,
      setItem: (key: string, value: string) => {
        if (refusesStorage) throw new Error("QuotaExceededError");
        stored[key] = value;
      }
    }
  });
  vi.stubGlobal("navigator", {
    mediaDevices: Object.assign(new EventTarget(), {
      getUserMedia: vi.fn(),
      enumerateDevices: async () => devices.map((kind) => ({ kind }))
    })
  });
  return {
    stored,
    switchedInAnotherTab: (value: string) => {
      stored[KEY] = value;
      events.dispatchEvent(Object.assign(new Event("storage"), { key: KEY }));
    }
  };
}

// A page load: the module starts with nothing read.
async function load() {
  vi.resetModules();
  return import("./useCameraScan");
}

beforeEach(() => vi.resetModules());
afterEach(() => vi.unstubAllGlobals());

describe("the Camera Scanning switch", () => {
  it("is off on a device nobody turned it on for", async () => {
    device();
    expect((await load()).useCameraScanEnabled()).toBe(false);
  });

  it("stays on after a reload once turned on, and off once turned off", async () => {
    device();
    (await load()).setCameraScanEnabled(true);
    const reloaded = await load();
    expect(reloaded.useCameraScanEnabled()).toBe(true);
    reloaded.setCameraScanEnabled(false);
    expect((await load()).useCameraScanEnabled()).toBe(false);
  });

  it("is off when the stored value is not one it wrote", async () => {
    device({ stored: { [KEY]: "1" } });
    expect((await load()).useCameraScanEnabled()).toBe(false);
  });

  it("follows a change made in another tab of the device", async () => {
    const { switchedInAnotherTab } = device();
    const scan = await load();
    expect(scan.useCameraScanEnabled()).toBe(false);
    switchedInAnotherTab("true");
    expect(scan.useCameraScanEnabled()).toBe(true);
  });

  it("works for the visit when the browser refuses to store it", async () => {
    device({ refusesStorage: true });
    const scan = await load();
    scan.setCameraScanEnabled(true);
    expect(scan.useCameraScanEnabled()).toBe(true);
  });

  it("shows no buttons without HTTPS, even when it is on", async () => {
    device({ stored: { [KEY]: "true" }, secure: false });
    expect((await load()).useCameraScanEnabled()).toBe(false);
  });
});

describe("offering the switch", () => {
  const offered = async () => {
    const scan = await load();
    scan.useCameraScanOffered();
    await vi.waitFor(() => Promise.resolve());
    return scan.useCameraScanOffered();
  };

  it("is offered on a device with a camera", async () => {
    device();
    expect(await offered()).toBe(true);
  });

  it("is not offered on a device with only a microphone", async () => {
    device({ devices: ["audioinput"] });
    expect(await offered()).toBe(false);
  });

  it("is not offered without HTTPS", async () => {
    device({ secure: false });
    expect(await offered()).toBe(false);
  });

  it("stays offered while it is on, so it can be turned off with the camera unplugged", async () => {
    device({ stored: { [KEY]: "true" }, devices: [] });
    expect(await offered()).toBe(true);
  });
});

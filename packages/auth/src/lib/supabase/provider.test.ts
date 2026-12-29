// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { afterAll, describe, expect, it, vi } from "vitest";

// The client module reads its configuration once, at import.
vi.hoisted(() => {
  vi.stubEnv("SUPABASE_ANON_KEY", "sb_publishable_anon");
  vi.stubEnv("SUPABASE_URL", "http://supabase.test");
});
afterAll(() => vi.unstubAllEnvs());

const { createCarbonStore } = await import("./provider");

// A console terminal's operator pins out: the shell sends no token, and the
// browser's client, realtime included, must stop acting as them.
describe("the browser's token, cleared", () => {
  it("leaves realtime on the anon key, which RLS gives nothing, and its socket closed", async () => {
    const store = createCarbonStore("");
    const { carbon, setAuthToken } = store.getState();
    const disconnect = vi.spyOn(carbon.realtime, "disconnect");

    await setAuthToken("operator-token");
    await setAuthToken("");

    expect({
      store: store.getState().accessToken,
      realtime: carbon.realtime.accessTokenValue ?? null,
      disconnected: disconnect.mock.calls.length
    }).toEqual({
      store: "",
      realtime: "sb_publishable_anon",
      disconnected: 1
    });
  });
});

// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, test } from "vitest";
import {
  renderAttachment,
  renderDetachment,
  renderFor
} from "./attachments-sync";

describe("rendering an attachment", () => {
  test("is one set_event_triggers call with every list spelled out", () => {
    expect(
      renderAttachment("customer", {
        before: ["a"],
        after: ["b", "c"],
        events: true,
        statement: ["z", "y"]
      })
    ).toBe(
      "SELECT set_event_triggers('customer', ARRAY['a']::text[], ARRAY['b', 'c']::text[], true, ARRAY['y', 'z']::text[]);"
    );
  });

  test("a table without an entry is detached", () => {
    expect(renderFor({}, "customer")).toBe(renderDetachment("customer"));
    expect(renderDetachment("customer")).toBe(
      "SELECT set_event_triggers('customer');"
    );
  });
});

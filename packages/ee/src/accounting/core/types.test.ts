// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { expect, it } from "vitest";
import { JournalEntrySyncError } from "./posting";
import { toSyncResultError } from "./types";

// The ledger reads a structured failure's code to decide Warning or Failed.
it("keeps a structured failure whole and flattens anything else to its message", () => {
  const failure = {
    errorCode: "NAME_TOO_LONG" as const,
    message: "too long",
    warning: true
  };
  expect(toSyncResultError(new JournalEntrySyncError(failure))).toEqual(
    failure
  );
  expect(toSyncResultError(new Error("boom"))).toBe("boom");
  expect(toSyncResultError("boom")).toBe("boom");
});

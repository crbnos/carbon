// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import {
  chooseSyncMethod,
  getLockVerdict,
  hashMethodSnapshot,
  LOCKED_REVISION_MESSAGE,
  methodWriteRefusal,
  pickSyncDraft
} from "./items.service";

describe("getLockVerdict", () => {
  it.each([
    ["off", { ok: true, warn: false }],
    ["warn", { ok: true, warn: true, message: LOCKED_REVISION_MESSAGE }],
    ["enforce", { ok: false, warn: false, message: LOCKED_REVISION_MESSAGE }]
  ] as const)(
    "gives a locked revision under release control %s the matching verdict",
    (releaseControl, verdict) => {
      expect(getLockVerdict({ isLocked: true, releaseControl })).toEqual(
        verdict
      );
    }
  );
});

// Shared by the panel's push and the BOM sync (`loadMethodWriteRefusals`).
describe("methodWriteRefusal", () => {
  it.each(["off", "warn", "enforce"] as const)(
    "refuses a change notice's Draft under release control %s",
    (releaseControl) => {
      expect(
        methodWriteRefusal(
          { changeOrderId: "co_1", revisionStatus: "Design" },
          { noticeNumber: "ECO-000001", releaseControl }
        )
      ).toBe(
        "its make method is a Draft on change notice ECO-000001. Change the BOM there."
      );
    }
  );

  it("refuses a change notice's Draft whose number could not be read", () => {
    expect(
      methodWriteRefusal(
        { changeOrderId: "co_1", revisionStatus: null },
        { noticeNumber: undefined, releaseControl: "off" }
      )
    ).toBe(
      "its make method is a Draft on a change notice. Change the BOM there."
    );
  });

  it.each(["off", "warn", "enforce"] as const)(
    "refuses a Draft waiting on its release under release control %s",
    (releaseControl) => {
      expect(
        methodWriteRefusal(
          {
            changeOrderId: null,
            revisionStatus: "Design",
            releasePending: true
          },
          { releaseControl }
        )
      ).toBe(
        "its make method is waiting for release approval. Withdraw the request to change it."
      );
    }
  );

  it.each([
    ["enforce", LOCKED_REVISION_MESSAGE],
    ["warn", null],
    ["off", null]
  ] as const)(
    "gives a released revision under release control %s the BOM editor's verdict",
    (releaseControl, refusal) => {
      expect(
        methodWriteRefusal(
          { changeOrderId: null, revisionStatus: "Production" },
          { releaseControl }
        )
      ).toBe(refusal);
    }
  );
});

describe("chooseSyncMethod", () => {
  it("skips a refused method, Draft or Active, and keeps its id", () => {
    expect(
      chooseSyncMethod({ id: "mm_draft", status: "Draft" }, "held")
    ).toEqual({ action: "skip", makeMethodId: "mm_draft", reason: "held" });
    expect(
      chooseSyncMethod({ id: "mm_active", status: "Active" }, "released")
    ).toEqual({
      action: "skip",
      makeMethodId: "mm_active",
      reason: "released"
    });
  });

  it("rewrites a Draft no notice holds", () => {
    expect(
      chooseSyncMethod({ id: "mm_draft", status: "Draft" }, undefined)
    ).toEqual({ action: "write", makeMethodId: "mm_draft" });
  });

  it("never edits an Active method: it goes through a Draft", () => {
    expect(
      chooseSyncMethod({ id: "mm_active", status: "Active" }, null)
    ).toEqual({ action: "draftFromActive", activeMakeMethodId: "mm_active" });
  });

  it("refuses an Archived method and keeps its id", () => {
    expect(
      chooseSyncMethod({ id: "mm_archived", status: "Archived" }, null)
    ).toMatchObject({ action: "skip", makeMethodId: "mm_archived" });
  });
});

describe("pickSyncDraft", () => {
  it("takes the newest Draft no change notice holds", () => {
    expect(
      pickSyncDraft([
        { id: "v2", version: 2, changeOrderId: null },
        { id: "v4", version: 4, changeOrderId: null },
        { id: "v3", version: 3, changeOrderId: null }
      ])?.id
    ).toBe("v4");
  });

  // A notice's Draft is max(version) + 1, so a newest-first pick lands on it.
  it("finds none when every Draft is a change notice's", () => {
    expect(
      pickSyncDraft([{ id: "v2", version: 2, changeOrderId: "co_1" }])
    ).toBeNull();
    expect(pickSyncDraft([])).toBeNull();
  });
});

// -----------------------------------------------------------------------------
// planMethodChange
// -----------------------------------------------------------------------------

/**
 * An item method: op 10 (steps s1, s2; tool t1 linked to s1; part p1 linked
 * to s1) and op 20 (step s3). A row's lineage id is `L-` and its id.
 */

describe("hashMethodSnapshot", () => {
  // A snapshot read back from jsonb comes with its keys in another order.
  it("hashes one snapshot the same whatever the order of its keys", () => {
    const step = { lineage: "L-s1", name: "Saw", sortOrder: 1 };
    const snapshot = (row: Record<string, unknown>) => ({
      rows: {
        operation: [],
        step: [row],
        slide: [],
        parameter: [],
        tool: [],
        material: []
      },
      toolSteps: [],
      materialSteps: [],
      materialUses: []
    });
    const reordered = Object.fromEntries(Object.entries(step).toReversed());
    expect(hashMethodSnapshot(snapshot(reordered))).toBe(
      hashMethodSnapshot(snapshot(step))
    );
    expect(hashMethodSnapshot(snapshot({ ...step, name: "Grind" }))).not.toBe(
      hashMethodSnapshot(snapshot(step))
    );
  });
});

// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { describe, expect, it } from "vitest";
import { toMountRichText } from "./nc-payload";
import {
  addMinutes,
  carbonDispositionFor,
  decideMountNcRead,
  isDue,
  nextMountNcProblem,
  readMountState
} from "./nc-read";
import type { MountIssue, MountNcConfig, MountNcLink } from "./nc-types";
import { MountApiError } from "./types";

const NOW = "2026-12-18T10:00:00.000Z";

const config: MountNcConfig = {
  version: 1,
  definitionId: "def_nc",
  configuredAt: NOW,
  types: { production: "type_prod", customer: "type_cust" },
  statuses: [
    { id: "st_new", title: "New", match: "open", isDefault: true },
    {
      id: "st_progress",
      title: "In progress",
      match: "open",
      isDefault: false
    },
    { id: "st_closed", title: "Closed", match: "closed", isDefault: false },
    {
      id: "st_rejected",
      title: "Rejected",
      match: "rejected",
      isDefault: false
    }
  ],
  fields: {
    severity: "f_sev",
    parts: "f_parts",
    customer: "f_cust",
    supplier: null,
    quantity: "f_qty",
    serials: "f_serials",
    closureDisposition: "f_disp",
    closingComment: "f_comment"
  },
  severity: {
    Low: "sev_minor",
    Medium: "sev_serious",
    High: "sev_critical",
    Critical: null
  },
  dispositions: [
    { id: "d_asis", title: "Use as is", action: "useAsIs" },
    { id: "d_rework", title: "Rework", action: "rework" },
    { id: "d_scrap", title: "Scrap, serial part", action: "scrapSerial" },
    { id: "d_mixed", title: "Mixed", action: "person" }
  ],
  partDefinitionId: "def_parts",
  customerTypeId: null,
  supplierTypeId: null,
  productionOrder: null,
  warnings: []
};

function issue(
  fields: Partial<MountIssue> & Record<string, unknown>
): MountIssue {
  return {
    id: "mnc_1",
    identifier: "NCR000001",
    statusId: "st_new",
    ...fields
  };
}

function read(
  mountIssue: MountIssue,
  link: MountNcLink = {},
  carbonStatus: "Registered" | "In Progress" | "Closed" = "In Progress"
) {
  return decideMountNcRead({
    link,
    mount: readMountState(mountIssue, config),
    config,
    carbonStatus,
    readableId: "NCR000001",
    now: NOW,
    completeAfterMinutes: 60
  });
}

describe("readMountState", () => {
  it("reads the status match, closure disposition and closing comment", () => {
    const state = readMountState(
      issue({
        statusId: "st_closed",
        f_disp: "d_asis",
        f_comment: toMountRichText(["Accepted after review."]),
        completedAt: NOW,
        completedById: "member_1"
      }),
      config
    );
    expect(state).toMatchObject({
      match: "closed",
      statusTitle: "Closed",
      dispositionId: "d_asis",
      dispositionTitle: "Use as is",
      closingComment: "Accepted after review.",
      completedById: "member_1"
    });
  });

  it("reads a status setup never matched as open, so it never completes", () => {
    expect(
      readMountState(issue({ statusId: "st_added_later" }), config).match
    ).toBe("open");
  });
});

describe("decideMountNcRead", () => {
  it("leaves a new NC registered while Mount has it at its first status", () => {
    const { effects } = read(issue({ statusId: "st_new" }), {}, "Registered");
    expect(effects).toEqual([]);
  });

  it("starts the NC in Carbon when Mount moves it on", () => {
    const { effects } = read(
      issue({ statusId: "st_progress" }),
      {},
      "Registered"
    );
    expect(effects).toEqual([{ type: "startInCarbon" }]);
  });

  it("queues a close with Use as is for completion after the wait", () => {
    const { link, effects } = read(
      issue({ statusId: "st_closed", f_disp: "d_asis", completedAt: NOW })
    );
    expect(link.completion).toMatchObject({
      state: "waiting",
      dispositionId: "d_asis",
      dueAt: "2026-12-18T11:00:00.000Z"
    });
    expect(effects).toEqual([]);
  });

  it("sends a close without a closure disposition to a person", () => {
    const { link, effects } = read(issue({ statusId: "st_closed" }));
    expect(link.completion).toMatchObject({
      state: "ready",
      cause: "noDisposition"
    });
    expect(effects).toEqual([
      expect.objectContaining({
        type: "notify",
        title: "NCR000001 is ready to complete"
      })
    ]);
  });

  it("sends Mixed to a person", () => {
    const { link } = read(issue({ statusId: "st_closed", f_disp: "d_mixed" }));
    expect(link.completion).toMatchObject({ state: "ready", cause: "person" });
  });

  it("sends a value setup has not matched to a person", () => {
    const { link } = read(
      issue({ statusId: "st_closed", f_disp: "d_new_value" })
    );
    expect(link.completion).toMatchObject({
      state: "ready",
      cause: "unmatchedDisposition"
    });
  });

  it("drops the queued completion when Mount reopens the NC during the wait", () => {
    const waiting: MountNcLink = {
      mount: {
        match: "closed",
        statusId: "st_closed",
        dispositionId: "d_asis"
      },
      completion: {
        state: "waiting",
        dispositionId: "d_asis",
        dueAt: NOW,
        at: NOW
      }
    };
    const { link } = read(issue({ statusId: "st_progress" }), waiting);
    expect(link.completion).toBeNull();
  });

  it("keeps the wait when the same close is read again", () => {
    const first = read(
      issue({ statusId: "st_closed", f_disp: "d_asis", completedAt: NOW })
    );
    const again = decideMountNcRead({
      link: first.link,
      mount: readMountState(
        issue({ statusId: "st_closed", f_disp: "d_asis", completedAt: NOW }),
        config
      ),
      config,
      carbonStatus: "In Progress",
      readableId: "NCR000001",
      now: "2026-12-18T10:05:00.000Z",
      completeAfterMinutes: 60
    });
    expect(again.link.completion).toEqual(first.link.completion);
    expect(again.effects).toEqual([]);
  });

  it("requeues when the closure disposition changes during the wait", () => {
    const first = read(issue({ statusId: "st_closed", f_disp: "d_asis" }));
    const changed = read(
      issue({ statusId: "st_closed", f_disp: "d_mixed" }),
      first.link
    );
    expect(changed.link.completion).toMatchObject({
      state: "ready",
      cause: "person"
    });
  });

  // Setup ran again, or the value was renamed: waiting would never end.
  it("sends a wait to a person when its value no longer completes on its own", () => {
    const first = read(issue({ statusId: "st_closed", f_disp: "d_asis" }));
    const remapped = decideMountNcRead({
      link: first.link,
      mount: readMountState(
        issue({ statusId: "st_closed", f_disp: "d_asis" }),
        config
      ),
      config: {
        ...config,
        dispositions: [{ id: "d_asis", title: "Use as is", action: "person" }]
      },
      carbonStatus: "In Progress",
      readableId: "NCR000001",
      now: NOW,
      completeAfterMinutes: 60
    });
    expect(remapped.link.completion).toMatchObject({
      state: "ready",
      cause: "person"
    });
    expect(remapped.effects).toHaveLength(1);
  });

  it("flags a rejection once and changes nothing in Carbon", () => {
    const first = read(issue({ statusId: "st_rejected" }));
    expect(first.link.flag?.kind).toBe("rejected");
    expect(first.effects).toHaveLength(1);
    const again = read(issue({ statusId: "st_rejected" }), first.link);
    expect(again.effects).toEqual([]);
  });

  it("flags a reopen after Carbon completed and changes nothing", () => {
    const completed: MountNcLink = {
      mount: {
        match: "closed",
        statusId: "st_closed",
        dispositionId: "d_asis"
      },
      completion: {
        state: "completed",
        by: "mount",
        dispositionId: "d_asis",
        at: NOW
      }
    };
    const { link, effects } = read(
      issue({ statusId: "st_progress" }),
      completed,
      "Closed"
    );
    expect(link.flag?.kind).toBe("reopenedAfterComplete");
    expect(link.completion?.state).toBe("completed");
    expect(effects).toHaveLength(1);
  });

  it("flags a closure disposition changed after Carbon completed", () => {
    const completed: MountNcLink = {
      mount: {
        match: "closed",
        statusId: "st_closed",
        dispositionId: "d_asis"
      },
      completion: {
        state: "completed",
        by: "mount",
        dispositionId: "d_asis",
        at: NOW
      }
    };
    const { link, effects } = read(
      issue({ statusId: "st_closed", f_disp: "d_rework" }),
      completed,
      "Closed"
    );
    expect(link.flag?.kind).toBe("dispositionChanged");
    expect(effects).toHaveLength(1);
  });

  it("never completes again an NC a person reopened in Carbon after Carbon completed it", () => {
    const completed: MountNcLink = {
      mount: {
        match: "closed",
        statusId: "st_closed",
        dispositionId: "d_asis"
      },
      completion: {
        state: "completed",
        by: "mount",
        dispositionId: "d_asis",
        at: NOW
      }
    };
    const { link, effects } = read(
      issue({ statusId: "st_closed", f_disp: "d_asis", completedAt: NOW }),
      completed,
      "Registered"
    );
    expect(link.completion).toEqual(completed.completion);
    expect(effects).toEqual([]);
  });

  it("records a completion made by a person in Carbon", () => {
    const ready: MountNcLink = {
      completion: { state: "ready", cause: "person", at: NOW }
    };
    const { link } = read(
      issue({ statusId: "st_closed", f_disp: "d_mixed" }),
      ready,
      "Closed"
    );
    expect(link.completion).toMatchObject({ state: "completed", by: "person" });
  });
});

describe("completion helpers", () => {
  it("maps only the three automatic actions to a Carbon disposition", () => {
    expect(carbonDispositionFor("useAsIs")).toEqual({
      disposition: "Use As Is",
      serialOnly: false
    });
    expect(carbonDispositionFor("rework")).toEqual({
      disposition: "Rework",
      serialOnly: false
    });
    expect(carbonDispositionFor("scrapSerial")).toEqual({
      disposition: "Scrap",
      serialOnly: true
    });
    expect(carbonDispositionFor("person")).toBeNull();
  });

  it("adds minutes to an instant and compares instants", () => {
    expect(addMinutes("2026-12-18T23:30:00.000Z", 60)).toBe(
      "2026-12-19T00:30:00.000Z"
    );
    expect(isDue("2026-12-18T09:59:59.000Z", NOW)).toBe(true);
    expect(isDue("2026-12-18T10:00:01.000Z", NOW)).toBe(false);
    expect(isDue(null, NOW)).toBe(false);
  });
});

describe("nextMountNcProblem", () => {
  it("retries a temporary failure with a growing wait", () => {
    const first = nextMountNcProblem(
      null,
      new MountApiError("Mount is down", 503),
      NOW
    );
    expect(first).toMatchObject({
      attempts: 1,
      final: false,
      retryAt: "2026-12-18T10:01:00.000Z"
    });
    const third = nextMountNcProblem(
      { ...first, attempts: 2 },
      new Error("timeout"),
      NOW
    );
    expect(third).toMatchObject({
      attempts: 3,
      retryAt: "2026-12-18T10:04:00.000Z",
      firstAt: NOW
    });
  });

  it("never waits more than an hour between tries", () => {
    const later = nextMountNcProblem(
      { reason: "x", firstAt: NOW, at: NOW, attempts: 12, final: false },
      new Error("down"),
      "2026-12-18T12:00:00.000Z"
    );
    expect(later.retryAt).toBe("2026-12-18T13:00:00.000Z");
  });

  it("waits for a person when Mount refuses the NC", () => {
    expect(
      nextMountNcProblem(null, new MountApiError("Title is required", 400), NOW)
    ).toMatchObject({ final: true, retryAt: null });
  });

  it("keeps retrying an expired token or a rate limit", () => {
    expect(
      nextMountNcProblem(null, new MountApiError("Unauthorized", 401), NOW)
        .final
    ).toBe(false);
    expect(
      nextMountNcProblem(null, new MountApiError("Too many requests", 429), NOW)
        .final
    ).toBe(false);
  });

  it("stops after 24 hours of failures", () => {
    const old = {
      reason: "x",
      firstAt: "2026-12-17T10:00:00.000Z",
      at: NOW,
      attempts: 30,
      final: false
    };
    expect(nextMountNcProblem(old, new Error("down"), NOW)).toMatchObject({
      final: true,
      retryAt: null
    });
  });
});

describe("a close without a disposition stays countable", () => {
  it("keeps the cause when a person completes the NC in Carbon", () => {
    const { link } = read(
      issue({ statusId: "st_closed" }),
      { completion: { state: "ready", cause: "noDisposition", at: NOW } },
      "Closed"
    );
    expect(link.completion).toEqual({
      state: "completed",
      by: "person",
      cause: "noDisposition",
      dispositionId: null,
      at: NOW
    });
  });
});

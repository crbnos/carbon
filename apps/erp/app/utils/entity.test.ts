// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { NotificationEvent } from "@carbon/notifications";
import { describe, expect, it } from "vitest";
import { getEntityPath, getRecordPath } from "./entity";
import { notificationTarget } from "./notification-target";
import { path } from "./path";

describe("a material request", () => {
  // The ERP has no page for one: the line feeder works them on the MES board.
  it("opens the MES material request board", () => {
    const board = path.to.external.mesMaterialRequests;

    expect(getRecordPath("materialRequest", "mreq_1")).toBe(board);
    expect(getEntityPath("mreq_1")).toBe(board);
    // `external` sends `/api/link` off this origin: a same-origin redirect lands home.
    expect(
      notificationTarget(
        NotificationEvent.Workflow,
        "mreq_1",
        "materialRequest"
      )
    ).toEqual({ path: board, download: false, external: true });
  });
});

describe("a stock transfer and its kanban", () => {
  // A workflow posting a kanban-created transfer to Slack links both through `/api/link`.
  it("open their own pages", () => {
    expect(
      notificationTarget(NotificationEvent.Workflow, "st_1", "stockTransfer")
    ).toEqual({
      path: path.to.stockTransfer("st_1"),
      download: false,
      external: false
    });
    expect(getRecordPath("kanban", "kb_1")).toBe(path.to.kanban("kb_1"));
  });
});

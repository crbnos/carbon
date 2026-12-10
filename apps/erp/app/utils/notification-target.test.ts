// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { NotificationEvent } from "@carbon/notifications";
import { describe, expect, it } from "vitest";
import { notificationTarget } from "./notification-target";
import { path } from "./path";

describe("notificationTarget", () => {
  // Responders answer help calls on the MES board, not on an ERP page.
  it("a help call leads to the MES help call board in a full page load", () => {
    expect(
      notificationTarget(NotificationEvent.HelpCallCreated, "hc1")
    ).toEqual({
      path: path.to.external.mesHelpCalls,
      download: false,
      external: true
    });
    expect(path.to.external.mesHelpCalls).toMatch(
      /^https?:\/\/.+\/x\/help-calls$/
    );
  });

  it("an ERP record stays in the app", () => {
    expect(
      notificationTarget(NotificationEvent.MaintenanceDispatchCreated, "md1")
    ).toEqual({
      path: path.to.maintenanceDispatch("md1"),
      download: false,
      external: false
    });
  });
});

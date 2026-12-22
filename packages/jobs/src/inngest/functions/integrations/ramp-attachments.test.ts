// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { InngestTestEngine } from "@inngest/test";
import { describe, expect, it } from "vitest";
import { rampAttachmentsFunction } from "./ramp-attachments";

/** The steps that follow a push with this outcome. */
async function stepsAfter(pushed: {
  sent: number;
  refused: number;
  more: boolean;
}) {
  const reached: string[] = [];
  const step = (id: string, value: unknown) => ({
    id,
    handler: () => {
      reached.push(id);
      return value;
    }
  });
  await new InngestTestEngine({
    function: rampAttachmentsFunction,
    events: [
      { name: "carbon/ramp-attachments", data: { companyId: "company-1" } }
    ],
    steps: [
      step("send-attachments", {
        ...pushed,
        failed: pushed.refused,
        updatedBy: "user-1"
      }),
      step("notify-refused", { notified: true }),
      step("send-the-rest", { ids: [] })
    ]
  }).execute();
  return reached.filter((id) => id !== "send-attachments");
}

describe("rampAttachmentsFunction", () => {
  it.each([
    [
      "starts another run for the files it had no time for",
      { sent: 1, refused: 0, more: true },
      ["send-the-rest"]
    ],
    [
      "waits for the hourly sync when it sent nothing",
      { sent: 0, refused: 0, more: true },
      []
    ],
    [
      "tells someone about a file Ramp refused",
      { sent: 1, refused: 1, more: false },
      ["notify-refused"]
    ],
    [
      "does nothing more when all is sent",
      { sent: 2, refused: 0, more: false },
      []
    ]
  ])("%s", async (_, pushed, steps) => {
    expect(await stepsAfter(pushed)).toEqual(steps);
  });
});

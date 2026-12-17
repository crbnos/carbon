// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { InngestTestEngine } from "@inngest/test";
import type { GetStepTools } from "inngest";
import { describe, expect, it } from "vitest";
import { inngest } from "../../client";
import {
  drainInPasses,
  type HistoryDrain,
  historyRefs
} from "./accounting-history-sync";

describe("historyRefs", () => {
  // A payment sent before its invoice would push the invoice itself, outside
  // the history run's own accounting.
  it("sends documents before the payments that settle them", () => {
    expect(
      historyRefs({
        payment: ["pay_1"],
        journalEntry: ["je_1"],
        invoice: ["inv_1"],
        bill: ["bill_1"],
        creditMemo: ["cm_1"],
        supplierCredit: ["sc_1"]
      })
    ).toEqual([
      { entityType: "invoice", entityId: "inv_1" },
      { entityType: "bill", entityId: "bill_1" },
      { entityType: "creditMemo", entityId: "cm_1" },
      { entityType: "supplierCredit", entityId: "sc_1" },
      { entityType: "journalEntry", entityId: "je_1" },
      { entityType: "payment", entityId: "pay_1" }
    ]);
  });
});

describe("drainInPasses", () => {
  const drained = (claimed: number): HistoryDrain => ({
    claimed,
    completed: claimed,
    failed: 0,
    skipped: 0
  });

  /** A drain whose passes claim `claims` in turn. */
  const drains = (...claims: number[]) => {
    let pass = 0;
    return async () => drained(claims[pass++] ?? 0);
  };

  const run = (drain: () => Promise<HistoryDrain>, maxPasses?: number) =>
    new InngestTestEngine({
      function: inngest.createFunction(
        { id: "drain-in-passes", triggers: { event: "test/drain" } },
        ({ step }) => drainInPasses({ step, id: "drain", drain, maxPasses })
      )
    }).execute();

  // One drain claims a bounded number of operations: a large history send
  // left the rest Pending.
  it("drains until a pass claims nothing", async () => {
    const { result } = await run(drains(500, 120, 0));

    expect(result).toEqual({
      passes: [drained(500), drained(120), drained(0)],
      stoppedBy: null
    });
  });

  it("stops at the pass limit", async () => {
    const { result } = await run(drains(500, 500, 500, 500), 2);

    expect(result).toEqual({
      passes: [drained(500), drained(500)],
      stoppedBy: null
    });
  });

  // The test engine models no retries, so the step Inngest gives up on is
  // stood in for: its run rejects. The payments the drain parked are then
  // re-driven all the same.
  it("reports a pass that ran out of retries instead of failing the run", async () => {
    let calls = 0;
    const step: Pick<GetStepTools<typeof inngest>, "run"> = {
      run: (async () => {
        calls++;
        if (calls === 2) throw new Error("Rate limit exceeded");
        return drained(500);
      }) as never
    };

    expect(await drainInPasses({ step, id: "drain", drain: drains() })).toEqual(
      { passes: [drained(500)], stoppedBy: "Rate limit exceeded" }
    );
  });
});

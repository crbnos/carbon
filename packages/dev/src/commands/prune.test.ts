// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { planPrune, planSharedPrune } from "./prune.js";

const slots = {
  live: { worktreeRoot: "/work/live" },
  gone: { worktreeRoot: "/work/gone" }
};
const exists = (path: string) => path === "/work/live";

describe("planPrune", () => {
  it("prunes a stack with no slot and keeps a live one", () => {
    const stacks = ["carbon-live", "carbon-gone", "carbon-stray"];
    expect(planPrune(slots, stacks, { exists }).projects).toEqual([
      "carbon-gone",
      "carbon-stray"
    ]);
  });
});

describe("planSharedPrune", () => {
  const isShared = (slug: string) => slug !== "carbon-iso";

  it("drops only the wt_ databases no live slot owns", () => {
    const plan = planSharedPrune(
      ["carbon-a"],
      ["wt_carbon_a", "wt_carbon_gone"],
      [],
      { isShared }
    );
    expect(plan.databases).toEqual(["wt_carbon_gone"]);
  });

  it("removes old private volumes of shared worktrees, never of an isolated one", () => {
    const plan = planSharedPrune(
      ["carbon-a", "carbon-iso"],
      [],
      [
        "carbon-carbon-a_pgdata",
        "carbon-carbon-a_storage",
        "carbon-carbon-iso_pgdata",
        "carbon-postgres-data"
      ],
      { isShared }
    );
    expect(plan.volumes).toEqual([
      "carbon-carbon-a_pgdata",
      "carbon-carbon-a_storage"
    ]);
  });
});

// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { getLogger } from "@carbon/logger";
import { testContext } from "@tests/helpers/test-context";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { issueMaterial } from "~/modules/inventory/inventory.service";
import { invokePosting } from "~/modules/shared/shared.service";

// Handles that name their group, so the runner reads nothing: the bodies
// below refuse before they touch the database.
const handles = {
  db: {} as never,
  companyId: "company-1",
  userId: "user-1",
  companyGroupId: "group-1"
};

// `issue` throws a plain Error for this before any read.
const noChildren = {
  type: "trackedEntitiesToOperation" as const,
  parentTrackedEntityId: "lot-1",
  children: []
};

describe("a posting's refusal", () => {
  it("is a 400 from issue, whoever runs it", async () => {
    const fromHandles = await invokePosting(
      handles,
      "issue",
      noChildren,
      issueMaterial
    );
    const ctx = testContext({
      actor: { type: "system", onBehalfOf: "user-1" }
    });
    const fromContext = await invokePosting(
      ctx,
      "issue",
      noChildren,
      issueMaterial
    );

    for (const result of [fromHandles, fromContext]) {
      expect(result.error).toMatchObject({
        status: 400,
        message: "Children are required"
      });
    }
  });

  it("shows a plain Error's message from any posting, and logs it as an error where the posting expects none", async () => {
    const logger = getLogger("api");
    const error = vi.spyOn(logger, "error");
    const result = await invokePosting(
      handles,
      "test-posting",
      {},
      async () => {
        throw new Error("Children are required");
      }
    );

    expect(result.error).toMatchObject({
      category: "validation",
      status: 400,
      message: "Children are required"
    });
    expect(error).toHaveBeenCalledOnce();
    error.mockRestore();
  });
});

describe("a caller's permission", () => {
  it("is resolved on the input as the posting's schema parses it", async () => {
    // A caller holding the unit tests' service-role key is the system; the
    // runner reads only the key, so no client is needed.
    const client = { supabaseKey: "test" } as never;

    const result = await invokePosting(
      { ...handles, client },
      "test-posting",
      { mode: "SCAN" },
      async (_ctx, input) => input,
      {
        as: { by: "mode", rules: { scan: {} } },
        schema: z.object({ mode: z.string().toLowerCase() })
      }
    );

    expect(result).toEqual({ data: { mode: "SCAN" }, error: null });
  });
});

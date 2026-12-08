// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A picking list's status follows its lines, whichever path wrote them: the
// database sets it.

import { type Company, createJob, unwrap } from "@tests/helpers/company";
import { stockPart } from "@tests/helpers/documents";
import { handlesOf } from "@tests/helpers/handles";
import { createBin, createPickingList } from "@tests/helpers/picking";
import { expect, test } from "@tests/helpers/test";
import { describe } from "vitest";
import {
  pickPickingListLineChecked,
  setPickingListStatus
} from "~/modules/inventory/inventory.server";
import { postPicking } from "~/modules/inventory/inventory.service";
import { invokePosting } from "~/modules/shared/shared.service";

/** A Draft picking list of two lines, 2 parts each, with 10 on hand. */
async function draftList(company: Company) {
  await stockPart(company, 10);
  const list = await createPickingList(company, await createJob(company), {
    status: "Draft",
    quantities: [2, 2],
    from: null,
    to: await createBin(company, "lineside")
  });
  return {
    pickingListId: list.pickingListId,
    first: { ...list, pickingListLineId: list.lineIds[0]! },
    second: { ...list, pickingListLineId: list.lineIds[1]! }
  };
}

async function statusOf(company: Company, pickingListId: string) {
  const list = await company.db
    .selectFrom("pickingList")
    .select("status")
    .where("id", "=", pickingListId)
    .executeTakeFirstOrThrow();
  return list.status;
}

/** Moves picked stock without the check that the list is open, as a pick that
 *  read the list before another one closed it. */
async function postToLine(
  company: Company,
  type: "inventory" | "unpickInventory",
  line: { pickingListId: string; pickingListLineId: string }
) {
  unwrap(
    await invokePosting(
      handlesOf(company.ctx),
      "post-picking",
      {
        type,
        pickingListId: line.pickingListId,
        pickingListLineId: line.pickingListLineId,
        quantity: 2,
        locationId: company.locationId
      },
      postPicking
    )
  );
}

describe("a picking list's status", () => {
  test("the first pick starts a Draft list, and the last one completes it", async ({
    as,
    company
  }) => {
    const ctx = as.system();
    const { pickingListId, first, second } = await draftList(company);

    unwrap(await pickPickingListLineChecked(ctx, { ...first, quantity: 1 }));
    expect(await statusOf(company, pickingListId)).toBe("In Progress");

    unwrap(await pickPickingListLineChecked(ctx, { ...first, quantity: 2 }));
    expect(await statusOf(company, pickingListId)).toBe("In Progress");

    unwrap(await pickPickingListLineChecked(ctx, { ...second, quantity: 2 }));
    expect(await statusOf(company, pickingListId)).toBe("Completed");
  });

  test("a list with a line short of its quantity stays open, and finishing it makes it Partial", async ({
    as,
    company
  }) => {
    const ctx = as.system();
    const { pickingListId, first, second } = await draftList(company);

    unwrap(await pickPickingListLineChecked(ctx, { ...first, quantity: 2 }));
    unwrap(
      await pickPickingListLineChecked(ctx, {
        ...second,
        quantity: 1,
        markShort: true
      })
    );
    expect(await statusOf(company, pickingListId)).toBe("In Progress");

    unwrap(
      await setPickingListStatus(ctx, { pickingListId, status: "Completed" })
    );
    expect(await statusOf(company, pickingListId)).toBe("Partial");
  });

  test("a list picked in full is Partial, not Completed, while a line is marked Short", async ({
    as,
    company
  }) => {
    const ctx = as.system();
    const { pickingListId, first, second } = await draftList(company);

    unwrap(
      await pickPickingListLineChecked(ctx, {
        ...first,
        quantity: 2,
        markShort: true
      })
    );
    unwrap(await pickPickingListLineChecked(ctx, { ...second, quantity: 2 }));

    expect(await statusOf(company, pickingListId)).toBe("Partial");
  });

  test("an unpick reopens a list that has completed", async ({
    as,
    company
  }) => {
    const ctx = as.system();
    const { pickingListId, first, second } = await draftList(company);
    unwrap(await pickPickingListLineChecked(ctx, { ...first, quantity: 2 }));
    unwrap(await pickPickingListLineChecked(ctx, { ...second, quantity: 2 }));
    expect(await statusOf(company, pickingListId)).toBe("Completed");

    await postToLine(company, "unpickInventory", second);

    expect(await statusOf(company, pickingListId)).toBe("In Progress");
  });

  test("no pick or unpick changes a Cancelled list", async ({
    as,
    company
  }) => {
    const ctx = as.system();
    const { pickingListId, first, second } = await draftList(company);
    unwrap(await pickPickingListLineChecked(ctx, { ...first, quantity: 2 }));
    unwrap(
      await setPickingListStatus(ctx, { pickingListId, status: "Cancelled" })
    );

    await postToLine(company, "inventory", second);
    expect(await statusOf(company, pickingListId)).toBe("Cancelled");

    await postToLine(company, "unpickInventory", second);
    expect(await statusOf(company, pickingListId)).toBe("Cancelled");
  });
});

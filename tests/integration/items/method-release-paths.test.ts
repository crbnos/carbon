// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// @vitest-environment-options {"CARBON_EDITION":"enterprise"}

// A version goes Active only by a release: Make Active, an approved release
// request, a New Version that releases the only Draft, or a change notice.
// Each writes the version's snapshot and label, approves a release request
// waiting on it, and under an approval rule on the item waits on an approver
// (or, for a change notice, on the notice's own approval). Get Method writes
// into no version a commit could not change. Under a rule, a write that is no
// change request fills an empty version and changes no other.

import type { TwoCompanies } from "@tests/helpers/callers";
import {
  type Company,
  createJob,
  seed,
  unwrap,
  USER
} from "@tests/helpers/company";
import { getTestServiceRoleClient } from "@tests/helpers/supabase";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
import * as items from "~/modules/items/items.server";
import { createMakeMethodVersion } from "~/modules/items/items.service";
import * as production from "~/modules/production/production.server";
import { loadMethodWriteRefusals } from "~/modules/settings/settings.service";

type As = TwoCompanies["as"];

const HELD = { parts: "all", "production.jobs": "all" } as const;

const ALL_PARTS = {
  billOfMaterial: true,
  billOfProcess: true,
  parameters: true,
  tools: true,
  steps: true,
  workInstructions: true
};

/**
 * The assembly's version 1, a Draft with one operation, an `author` and an
 * `approver`; with `rule`, an approval rule on the assembly whose approver is
 * `approver`. A `twin` item's Draft, with an operation of its own, is a source
 * to copy from.
 */
async function assembly(company: Company, as: As, { rule = true } = {}) {
  const { db, companyId, prefix } = company;
  const author = `${prefix}-author`;
  const approver = `${prefix}-approver`;
  const twinId = `${prefix}-twin`;
  const processId = `${prefix}-release-process`;

  await seed(company, async (trx) => {
    // No triggers: a user row would want the groups onboarding makes.
    await sql`SET LOCAL session_replication_role = replica`.execute(trx);
    await trx
      .insertInto("user")
      .values(
        [author, approver].map((id) => ({
          id,
          email: `${id}@carbon.ms`,
          firstName: id,
          lastName: "Test"
        }))
      )
      .execute();
  });
  await seed(company, async (trx) => {
    await trx
      .insertInto("process")
      .values({
        id: processId,
        name: "Machining",
        defaultStandardFactor: "Minutes/Piece",
        companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("item")
      .values({
        id: twinId,
        readableId: `${prefix}-TWIN`,
        name: "Twin",
        type: "Part",
        itemTrackingType: "Inventory",
        replenishmentSystem: "Make",
        companyId,
        createdBy: USER
      })
      .execute();
    if (rule) {
      await trx
        .insertInto("approvalRule")
        .values({
          documentType: "methodChangeRequest",
          itemId: company.assemblyId,
          defaultApproverId: approver,
          approverGroupIds: [approver],
          companyId,
          createdBy: USER
        })
        .execute();
    }
  });

  const methodOf = async (itemId: string) =>
    (
      await db
        .selectFrom("makeMethod")
        .select("id")
        .where("itemId", "=", itemId)
        .where("companyId", "=", companyId)
        .executeTakeFirstOrThrow()
    ).id;
  const addOperation = (makeMethodId: string, description: string) =>
    db
      .insertInto("methodOperation")
      .values({
        makeMethodId,
        order: 1,
        processId,
        description,
        companyId,
        createdBy: USER
      })
      .execute();

  const v1 = await methodOf(company.assemblyId);
  await addOperation(v1, "Cut");
  const twin = await methodOf(twinId);
  await addOperation(twin, "Turn");

  return {
    author,
    approver,
    v1,
    twin,
    employee: (userId: string) => as.employee(HELD, { userId }),
    /** The assembly's versions, oldest first, as `[version, status, label]`. */
    versions: async () =>
      (
        await db
          .selectFrom("makeMethod")
          .select(["version", "status", "versionLabel"])
          .where("itemId", "=", company.assemblyId)
          .where("companyId", "=", companyId)
          .orderBy("version")
          .execute()
      ).map((m) => [Number(m.version), m.status, m.versionLabel]),
    /** The versions that have a snapshot. */
    snapshotted: async () =>
      (
        await db
          .selectFrom("methodVersionSnapshot")
          .select("makeMethodId")
          .where("companyId", "=", companyId)
          .orderBy("version")
          .execute()
      ).map((s) => s.makeMethodId),
    /** A version's release requests, newest first. */
    releases: (makeMethodId: string) =>
      db
        .selectFrom("approvalRequest")
        .select(["status", "requestedBy", "decisionBy"])
        .where("documentType", "=", "methodRelease")
        .where("documentId", "=", makeMethodId)
        .where("companyId", "=", companyId)
        .orderBy("requestedAt", "desc")
        .execute(),
    /** What each of the assembly's versions does, by version. */
    operations: async () =>
      (
        await db
          .selectFrom("methodOperation as o")
          .innerJoin("makeMethod as m", "m.id", "o.makeMethodId")
          .select(["m.version", "o.description"])
          .where("m.itemId", "=", company.assemblyId)
          .where("o.companyId", "=", companyId)
          .orderBy("m.version")
          .orderBy("o.description")
          .execute()
      ).map((o) => [Number(o.version), o.description])
  };
}

const newVersionOf = (v1: string) => ({
  copyFromId: v1,
  activeVersionId: v1,
  version: 2
});

test("under a rule, New Version from the only Draft is refused for someone who does not approve, and nothing changes", async ({
  as,
  company
}) => {
  const f = await assembly(company, as);

  const result = await items.createMethodVersion(
    f.employee(f.author),
    newVersionOf(f.v1)
  );

  expect(result).toBeRefused({
    category: "forbidden",
    message:
      "Release v1 before you start a new version: request its release, or ask an approver."
  });
  expect(await f.versions()).toEqual([[1, "Draft", null]]);
  expect(await f.snapshotted()).toEqual([]);
});

test("an approver's New Version releases the only Draft with its snapshot and label, and approves its waiting release", async ({
  as,
  company
}) => {
  const f = await assembly(company, as);
  unwrap(
    await items.requestMethodRelease(f.employee(f.author), {
      makeMethodId: f.v1,
      note: "First cut"
    })
  );

  const result = await items.createMethodVersion(
    f.employee(f.approver),
    newVersionOf(f.v1)
  );

  expect(result).toBeOk();
  expect(result.isOk() && result.value.released).toEqual({
    release: { versionLabel: "1.0.0", changeSize: "Patch", replaced: null },
    approvedRequest: { id: expect.any(String), requestedBy: f.author }
  });
  expect(await f.versions()).toEqual([
    [1, "Active", "1.0.0"],
    [2, "Draft", null]
  ]);
  expect(await f.snapshotted()).toEqual([f.v1]);
  expect(await f.releases(f.v1)).toEqual([
    { status: "Approved", requestedBy: f.author, decisionBy: f.approver }
  ]);
});

test("with no rule, New Version releases the only Draft with its snapshot and label", async ({
  as,
  company
}) => {
  const f = await assembly(company, as, { rule: false });

  const result = await items.createMethodVersion(
    f.employee(f.author),
    newVersionOf(f.v1)
  );

  expect(result).toBeOk();
  expect(await f.versions()).toEqual([
    [1, "Active", "1.0.0"],
    [2, "Draft", null]
  ]);
  expect(await f.snapshotted()).toEqual([f.v1]);
});

test("Get Method writes into no Active version and no Draft waiting on its release", async ({
  as,
  company
}) => {
  const f = await assembly(company, as);
  unwrap(
    await items.activateMethodVersion(f.employee(f.approver), { id: f.v1 })
  );
  const copied = await createMakeMethodVersion(
    getTestServiceRoleClient(),
    company.db,
    {
      copyFromId: f.v1,
      version: 2,
      companyId: company.companyId,
      createdBy: USER
    }
  );
  if (copied.error) throw copied.error;
  const v2 = copied.data.id;
  unwrap(
    await items.requestMethodRelease(f.employee(f.author), {
      makeMethodId: v2,
      note: "Turn it"
    })
  );
  const getMethod = (targetId: string) =>
    items.copyMethod(f.employee(f.approver), {
      sourceId: f.twin,
      targetId,
      ...ALL_PARTS
    });
  const before = await f.operations();

  const intoActive = await getMethod(f.v1);
  // An item target writes into its Active version.
  const intoItem = await getMethod(company.assemblyId);
  const intoPending = await getMethod(v2);

  const active = {
    category: "rule",
    message: "An Active or Archived version does not change: make a new version"
  };
  expect(intoActive).toBeRefused(active);
  expect(intoItem).toBeRefused(active);
  expect(intoPending).toBeRefused({
    category: "rule",
    message:
      "This version is waiting for release approval. Withdraw the request to change it."
  });
  expect(await f.operations()).toEqual(before);
});

test("under a rule, Get Method, a job's Save Method and a CAD sync change no version with content", async ({
  as,
  company
}) => {
  const f = await assembly(company, as);
  const { jobId } = await createJob(company, "save-back");
  const before = await f.operations();
  const needsApproval = {
    category: "rule",
    error: "approval_required",
    message: `Changes to ${company.prefix}-ASSY need approval. Make the change in the method editor and submit it for approval.`
  };

  const copied = await items.copyMethod(f.employee(f.approver), {
    sourceId: f.twin,
    targetId: f.v1,
    ...ALL_PARTS
  });
  const savedBack = await production.upsertMakeMethodFromJob(
    f.employee(f.approver),
    { sourceId: jobId, targetId: f.v1 }
  );
  const refusals = await loadMethodWriteRefusals(
    getTestServiceRoleClient(),
    company.db,
    company.companyId,
    [f.v1, f.twin].map((id) => ({
      itemId: id === f.v1 ? company.assemblyId : `${company.prefix}-twin`,
      method: { id, status: "Draft", changeOrderId: null },
      revisionStatus: null
    }))
  );

  expect(copied.isErr() && copied.error).toMatchObject(needsApproval);
  expect(savedBack.isErr() && savedBack.error).toMatchObject(needsApproval);
  expect([...refusals]).toEqual([
    [
      company.assemblyId,
      "changes to its make method need approval. Change the BOM in the method editor and submit it for approval."
    ]
  ]);
  expect(await f.operations()).toEqual(before);
});

test("under a rule, Get Method fills an empty Draft", async ({
  as,
  company
}) => {
  const f = await assembly(company, as);
  await company.db
    .deleteFrom("methodOperation")
    .where("makeMethodId", "=", f.v1)
    .where("companyId", "=", company.companyId)
    .execute();

  unwrap(
    await items.copyMethod(f.employee(f.author), {
      sourceId: f.twin,
      targetId: f.v1,
      ...ALL_PARTS
    })
  );

  expect(await f.operations()).toEqual([[1, "Turn"]]);
});

test("an approver's AI client releases a covered Draft by no New Version and no change notice", async ({
  as,
  company
}) => {
  const f = await assembly(company, as);
  const client = as.employee(HELD, { userId: f.approver, inPerson: false });
  const id = await changeNotice(company);

  const versioned = await items.createMethodVersion(client, newVersionOf(f.v1));
  const noticed = await items.addChangeNoticeAffectedItem(client, {
    changeNoticeId: id,
    itemId: company.assemblyId,
    changeType: "Version"
  });

  expect(versioned.isErr()).toBe(true);
  expect(noticed.isErr()).toBe(true);
  expect(await f.versions()).toEqual([[1, "Draft", null]]);
});

// ---------------------------------------------------------------------------
// A change notice's release of a method a rule covers.

async function changeNotice(company: Company) {
  return (
    await seed(company, (trx) =>
      trx
        .insertInto("changeOrder")
        .values({
          changeOrderId: `${company.prefix}-CN-${crypto.randomUUID().slice(0, 8)}`,
          name: "Cut it shorter",
          openDate: company.today,
          companyId: company.companyId,
          createdBy: USER
        })
        .returning("id")
        .executeTakeFirstOrThrow()
    )
  ).id;
}

const NOTICES = { parts: "all" } as const;

test("a change notice does not release an item's only Draft for someone who does not approve it", async ({
  as,
  company
}) => {
  const f = await assembly(company, as);
  const id = await changeNotice(company);

  const added = await items.addChangeNoticeAffectedItem(
    as.employee(NOTICES, { userId: f.author }),
    { changeNoticeId: id, itemId: company.assemblyId, changeType: "Version" }
  );

  expect(added).toBeRefused({
    category: "rule",
    message:
      "Release v1 before you start a new version: request its release, or ask an approver."
  });
  expect(await f.versions()).toEqual([[1, "Draft", null]]);
});

/** An approved Version notice of the assembly, at Implementation; with `gated`, its approval was asked and given. */
async function implementedNotice(
  company: Company,
  as: As,
  f: Awaited<ReturnType<typeof assembly>>,
  { gated }: { gated: boolean }
) {
  unwrap(
    await items.activateMethodVersion(f.employee(f.approver), { id: f.v1 })
  );
  if (gated) {
    await seed(company, (trx) =>
      trx
        .insertInto("approvalRule")
        .values({
          documentType: "changeOrder",
          defaultApproverId: USER,
          companyId: company.companyId,
          createdBy: USER
        })
        .execute()
    );
  }
  const id = await changeNotice(company);
  unwrap(
    await items.addChangeNoticeAffectedItem(as.system(), {
      changeNoticeId: id,
      itemId: company.assemblyId,
      changeType: "Version"
    })
  );
  const stages = [
    "Draft",
    "Start",
    "Engineering Complete",
    "Implementation"
  ] as const;
  for (const [index, fromStatus] of stages.slice(0, -1).entries()) {
    unwrap(
      await items.setChangeNoticeStatus(as.employee(NOTICES), {
        id,
        fromStatus,
        status: stages[index + 1]!
      })
    );
  }
  if (gated) {
    const request = await company.db
      .selectFrom("approvalRequest")
      .select("id")
      .where("documentType", "=", "changeOrder")
      .where("documentId", "=", id)
      .where("companyId", "=", company.companyId)
      .executeTakeFirstOrThrow();
    unwrap(
      await items.decideChangeNoticeApproval(as.employee(NOTICES), {
        changeNoticeId: id,
        approvalRequestId: request.id,
        decision: "Approved"
      })
    );
  }
  return {
    id,
    release: (userId: string, inPerson = true) =>
      items.setChangeNoticeStatus(as.employee(NOTICES, { userId, inPerson }), {
        id,
        fromStatus: "Implementation",
        status: "Done"
      }),
    status: async () =>
      (
        await company.db
          .selectFrom("changeOrder")
          .select("status")
          .where("id", "=", id)
          .executeTakeFirstOrThrow()
      ).status
  };
}

test("a change notice no one approved releases a method a rule covers only in an approver's hands", async ({
  as,
  company
}) => {
  const f = await assembly(company, as);
  const notice = await implementedNotice(company, as, f, { gated: false });

  const refused = await notice.release(f.author);
  const client = await notice.release(f.approver, false);

  expect(client.isErr()).toBe(true);
  expect(refused).toBeRefused({
    category: "rule",
    message: `The release of ${company.prefix}-ASSY needs approval: approve this change notice, or ask an approver of that item to release it.`
  });
  expect(await notice.status()).toBe("Implementation");
  expect(await f.versions()).toEqual([
    [1, "Active", "1.0.0"],
    [2, "Draft", null]
  ]);

  expect(await notice.release(f.approver)).toBeOk();
  expect(await notice.status()).toBe("Done");
  expect(await f.versions()).toEqual([
    [1, "Archived", "1.0.0"],
    [2, "Active", "1.0.1"]
  ]);
});

test("a change notice's own approval is the release's", async ({
  as,
  company
}) => {
  const f = await assembly(company, as);
  const notice = await implementedNotice(company, as, f, { gated: true });

  expect(await notice.release(f.author)).toBeOk();
  expect(await f.versions()).toEqual([
    [1, "Archived", "1.0.0"],
    [2, "Active", "1.0.1"]
  ]);
  expect(await f.snapshotted()).toHaveLength(2);
});

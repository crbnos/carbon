// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The writers of one item's make method version statuses, racing on two
// connections. In a race, a held row lock makes a writer wait at its first write, so
// the interleaving is the one the test names. Runs against the local
// database; skips without one.

import { createServiceContext } from "@carbon/api/service-fn.server";
import type { Kysely, KyselyDatabase } from "@carbon/database/client";
import { sql } from "kysely";
import {
  createMakeMethodVersion,
  syncMakeMethod
} from "~/modules/items/items.service";
import {
  convertDocument,
  invokePosting
} from "~/modules/shared/shared.service";
import { type Company, seed, USER } from "../../helpers/company";
import { createMethodImport } from "../../helpers/method-import";
import {
  deadlocked,
  race,
  raceRounds,
  raceTimeout,
  succeeded,
  unexpectedRefusals
} from "../../helpers/race";
import { expect, test } from "../../helpers/test";

function signal() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

async function backendPid(db: Kysely<KyselyDatabase>) {
  const { rows } = await sql<{
    pid: number;
  }>`SELECT pg_backend_pid() AS pid`.execute(db);
  return rows[0]!.pid;
}

// A second writer may wait on the first rather than on the held lock itself.
async function waitForBlockedConnection(
  db: Kysely<KyselyDatabase>,
  waitingPid: number
) {
  const deadline = performance.now() + 15_000;
  while (performance.now() < deadline) {
    const { rows } = await sql<{ blocked: boolean }>`
      SELECT cardinality(pg_blocking_pids(${waitingPid})) > 0 AS blocked
    `.execute(db);
    if (rows[0]?.blocked) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error("Expected database connection to wait for the held lock");
}

// Resolves once `running` settles or its connection waits on a lock.
async function waitForSettledOrBlocked(
  db: Kysely<KyselyDatabase>,
  running: Promise<unknown>,
  waitingPid: number
) {
  let settled = false;
  const settle = () => {
    settled = true;
  };
  void running.then(settle, settle);
  const deadline = performance.now() + 15_000;
  while (performance.now() < deadline) {
    if (settled) return;
    const { rows } = await sql<{ blocked: boolean }>`
      SELECT cardinality(pg_blocking_pids(${waitingPid})) > 0 AS blocked
    `.execute(db);
    if (rows[0]?.blocked) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error("Expected the write to finish or to wait for a lock");
}

/** The assembly's trigger-made v1 set Active, and Drafts v2 and v3. */
async function threeVersions(company: Company) {
  const v1 = await company.db
    .selectFrom("makeMethod")
    .select("id")
    .where("itemId", "=", company.assemblyId)
    .where("companyId", "=", company.companyId)
    .executeTakeFirstOrThrow();
  let drafts: { id: string }[] = [];
  await seed(company, async (trx) => {
    await trx
      .updateTable("makeMethod")
      .set({ status: "Active" })
      .where("id", "=", v1.id)
      .where("companyId", "=", company.companyId)
      .execute();
    drafts = await trx
      .insertInto("makeMethod")
      .values(
        [2, 3].map((version) => ({
          itemId: company.assemblyId,
          version,
          status: "Draft" as const,
          companyId: company.companyId,
          createdBy: USER
        }))
      )
      .returning("id")
      .execute();
  });
  return { v1: v1.id, v2: drafts[0]!.id, v3: drafts[1]!.id };
}

async function statuses(company: Company, ids: Record<string, string>) {
  const rows = await company.db
    .selectFrom("makeMethod")
    .select(["id", "status"])
    .where("id", "in", Object.values(ids))
    .where("companyId", "=", company.companyId)
    .execute();
  const byId = new Map(rows.map((row) => [row.id, row.status]));
  return Object.fromEntries(
    Object.entries(ids).map(([name, id]) => [name, byId.get(id)])
  );
}

function activate(
  f: { companyId: string },
  db: Kysely<KyselyDatabase>,
  makeMethodId: string
) {
  return invokePosting(
    { db, companyId: f.companyId, userId: USER },
    "convert",
    { type: "methodVersionToActive", id: makeMethodId },
    convertDocument
  );
}

test("two activations of one item's versions at once leave one version Active", async ({
  company,
  connect
}) => {
  const holder = await connect();
  const first = await connect();
  const second = await connect();
  const monitor = await connect();
  const held = signal();
  const release = signal();
  let holding: Promise<void> | undefined;
  const running: Promise<unknown>[] = [];
  try {
    const ids = await threeVersions(company);
    const firstPid = await backendPid(first);
    const secondPid = await backendPid(second);

    // Holds the Active v1, which both activations archive.
    holding = holder.transaction().execute(async (trx) => {
      await trx
        .selectFrom("makeMethod")
        .select("id")
        .where("id", "=", ids.v1)
        .where("companyId", "=", company.companyId)
        .forUpdate()
        .execute();
      held.resolve();
      await release.promise;
    });
    void holding.catch(() => {});
    await Promise.race([held.promise, holding]);

    const activatingV2 = activate(company, first, ids.v2);
    running.push(activatingV2);
    void activatingV2.catch(() => {});
    await waitForBlockedConnection(monitor, firstPid);

    const activatingV3 = activate(company, second, ids.v3);
    running.push(activatingV3);
    void activatingV3.catch(() => {});
    await waitForBlockedConnection(monitor, secondPid);

    release.resolve();
    await holding;
    expect((await activatingV2).error).toBeNull();
    expect((await activatingV3).error).toBeNull();

    // v3 waited for v2's activation, so it archived v2.
    expect(await statuses(company, ids)).toEqual({
      v1: "Archived",
      v2: "Archived",
      v3: "Active"
    });
  } finally {
    release.resolve();
    await holding?.catch(() => {});
    await Promise.allSettled(running);
  }
});

async function billOfMaterial(company: Company, makeMethodId: string) {
  const lines = await company.db
    .selectFrom("methodMaterial")
    .select(["itemId", "quantity"])
    .where("makeMethodId", "=", makeMethodId)
    .where("companyId", "=", company.companyId)
    .execute();
  return lines.map((line) => ({
    itemId: line.itemId,
    quantity: Number(line.quantity)
  }));
}

// The sync and a new version read the make method through PostgREST
// (the `client` fixture is the service role).

test("an Onshape sync into a Draft does not change it once it is Active", async ({
  client,
  company,
  connect,
  db
}) => {
  const holder = await connect();
  const syncing = await connect();
  const activating = await connect();
  const monitor = await connect();
  const held = signal();
  const release = signal();
  let holding: Promise<void> | undefined;
  const running: Promise<unknown>[] = [];
  try {
    const draft = await db
      .selectFrom("makeMethod")
      .select("id")
      .where("itemId", "=", company.assemblyId)
      .where("companyId", "=", company.companyId)
      .executeTakeFirstOrThrow();
    const line = await db
      .insertInto("methodMaterial")
      .values({
        makeMethodId: draft.id,
        itemId: company.partId,
        itemType: "Part",
        quantity: 2,
        unitOfMeasureCode: "EA",
        companyId: company.companyId,
        createdBy: USER
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    const syncPid = await backendPid(syncing);
    const activationPid = await backendPid(activating);

    // Holds the Draft's BOM line, which the sync deletes first.
    holding = holder.transaction().execute(async (trx) => {
      await trx
        .selectFrom("methodMaterial")
        .select("id")
        .where("id", "=", line.id)
        .where("companyId", "=", company.companyId)
        .forUpdate()
        .execute();
      held.resolve();
      await release.promise;
    });
    void holding.catch(() => {});
    await Promise.race([held.promise, holding]);

    const sync = syncMakeMethod(
      createServiceContext({
        actor: { type: "system", onBehalfOf: USER },
        company: { id: company.companyId, groupId: company.groupId },
        caller: client,
        system: () => client,
        pg: () => syncing,
        kv: () => {
          throw new Error("The sync reads no cache");
        }
      }),
      {
        type: "onshape",
        makeMethodId: draft.id,
        data: [
          {
            index: "1",
            id: company.partId,
            name: "Bracket",
            quantity: 3,
            replenishmentSystem: "Buy",
            defaultMethodType: "Pull from Inventory",
            data: {}
          }
        ]
      }
    );
    running.push(sync);
    void sync.catch(() => {});
    await waitForBlockedConnection(monitor, syncPid);

    // The BOM the version has when it becomes Active is the one it keeps.
    let activeBillOfMaterial: Awaited<ReturnType<typeof billOfMaterial>> = [];
    const activation = activate(company, activating, draft.id).then(
      async (result) => {
        activeBillOfMaterial = await billOfMaterial(company, draft.id);
        return result;
      }
    );
    running.push(activation);
    void activation.catch(() => {});
    await waitForSettledOrBlocked(monitor, activation, activationPid);

    release.resolve();
    await holding;
    await sync;
    expect((await activation).error).toBeNull();

    expect({
      status: (await statuses(company, { draft: draft.id })).draft,
      activeBillOfMaterial,
      billOfMaterial: await billOfMaterial(company, draft.id)
    }).toEqual({
      status: "Active",
      activeBillOfMaterial: [{ itemId: company.partId, quantity: 3 }],
      billOfMaterial: [{ itemId: company.partId, quantity: 3 }]
    });
  } finally {
    release.resolve();
    await holding?.catch(() => {});
    await Promise.allSettled(running);
  }
});

// Ids that sort v1 < v3 < v2: the file names v2 first, and an activation
// locks the item's versions in id order.
test("a method import into two versions and an activation of a third at once both complete", async ({
  connect,
  db
}) => {
  const methodImport = await createMethodImport(db);
  const holder = await connect();
  const importing = await connect();
  const activating = await connect();
  const monitor = await connect();
  const held = signal();
  const release = signal();
  let holding: Promise<void> | undefined;
  const running: Promise<unknown>[] = [];
  try {
    const assemblyId = methodImport.itemId("ASSY");
    const v1 = await methodImport.methodOf("ASSY");
    const v2 = `${assemblyId}-method-c`;
    const v3 = `${assemblyId}-method-b`;
    expect([v2, v3, v1].sort()).toEqual([v1, v3, v2]);
    await methodImport.db
      .insertInto("makeMethod")
      .values(
        [
          { id: v2, version: 2 },
          { id: v3, version: 3 }
        ].map((method) => ({
          ...method,
          itemId: assemblyId,
          status: "Draft" as const,
          companyId: methodImport.companyId,
          createdBy: USER
        }))
      )
      .execute();
    const importPid = await backendPid(importing);
    const activationPid = await backendPid(activating);

    // Holds the component, whose key every BOM line written for it shares.
    holding = holder.transaction().execute(async (trx) => {
      await trx
        .selectFrom("item")
        .select("id")
        .where("id", "=", methodImport.itemId("COMP-1"))
        .where("companyId", "=", methodImport.companyId)
        .forUpdate()
        .execute();
      held.resolve();
      await release.promise;
    });
    void holding.catch(() => {});
    await Promise.race([held.promise, holding]);

    const line = (version: string) => ({
      rowType: "BOM",
      parentId: "ASSY",
      componentId: "COMP-1",
      quantity: "1",
      makeMethodVersion: version
    });
    const imported = methodImport.run("bom", [line("2"), line("3")], importing);
    running.push(imported);
    void imported.catch(() => {});
    await waitForBlockedConnection(monitor, importPid);

    const activation = activate(methodImport, activating, v1);
    running.push(activation);
    void activation.catch(() => {});
    await waitForBlockedConnection(monitor, activationPid);

    release.resolve();
    await holding;
    const summary = await imported;
    const activated = await activation;

    const lines = await methodImport.db
      .selectFrom("methodMaterial")
      .select("makeMethodId")
      .where("makeMethodId", "in", [v2, v3])
      .where("companyId", "=", methodImport.companyId)
      .orderBy("makeMethodId")
      .execute();
    const status = await methodImport.db
      .selectFrom("makeMethod")
      .select("status")
      .where("id", "=", v1)
      .where("companyId", "=", methodImport.companyId)
      .executeTakeFirstOrThrow();
    expect({
      importErrors: summary.errors,
      activationError: activated.error?.message ?? null,
      linesOn: lines.map((row) => row.makeMethodId),
      v1: status.status
    }).toEqual({
      importErrors: [],
      activationError: null,
      linesOn: [v3, v2],
      v1: "Active"
    });
  } finally {
    release.resolve();
    await holding?.catch(() => {});
    await Promise.allSettled(running);
  }
});

// The New Version dialog offers to set the source Active when it is the
// item's only version; one activated since then must stay the only Active.
test("a new version leaves its Draft source Draft when another version is Active", async ({
  client,
  company,
  db
}) => {
  const source = await db
    .selectFrom("makeMethod")
    .select("id")
    .where("itemId", "=", company.assemblyId)
    .where("companyId", "=", company.companyId)
    .executeTakeFirstOrThrow();
  const active = await db
    .insertInto("makeMethod")
    .values({
      itemId: company.assemblyId,
      version: 3,
      status: "Active",
      companyId: company.companyId,
      createdBy: USER
    })
    .returning("id")
    .executeTakeFirstOrThrow();

  const result = await createMakeMethodVersion(client, db, {
    copyFromId: source.id,
    version: 2,
    activate: true,
    companyId: company.companyId,
    createdBy: USER
  });

  expect(result.error).toBeNull();
  expect(
    await statuses(company, {
      source: source.id,
      created: result.data?.id ?? "",
      active: active.id
    })
  ).toEqual({ source: "Draft", created: "Draft", active: "Active" });
});

const VERSION_ROUNDS = raceRounds(6);

// Each round adds two Draft versions to the assembly, then activates both and
// imports a BOM line into both at once. Earlier rounds' versions stay, so an
// activation also archives whichever version the round before left Active.
test(
  "two activations and a method import into the same versions at once leave one of the versions activated Active",
  { timeout: raceTimeout(VERSION_ROUNDS, 1_000) },
  async ({ db }) => {
    const methodImport = await createMethodImport(db);
    const assemblyId = methodImport.itemId("ASSY");
    await db
      .updateTable("makeMethod")
      .set({ status: "Active" })
      .where("id", "=", await methodImport.methodOf("ASSY"))
      .where("companyId", "=", methodImport.companyId)
      .execute();
    await race({
      rounds: VERSION_ROUNDS,
      setup: async (round) => {
        const versions = [2 * round, 2 * round + 1];
        const drafts = await db
          .insertInto("makeMethod")
          .values(
            versions.map((version) => ({
              itemId: assemblyId,
              version,
              status: "Draft" as const,
              companyId: methodImport.companyId,
              createdBy: USER
            }))
          )
          .returning("id")
          .execute();
        return { versions, ids: drafts.map((draft) => draft.id) };
      },
      operations: {
        firstActivation: (on, { ids }) => activate(methodImport, on, ids[0]!),
        secondActivation: (on, { ids }) => activate(methodImport, on, ids[1]!),
        import: async (on, { versions }) => {
          const summary = await methodImport.run(
            "bom",
            versions.map((version) => ({
              rowType: "BOM",
              parentId: "ASSY",
              componentId: "COMP-1",
              quantity: "1",
              makeMethodVersion: String(version)
            })),
            on
          );
          return { error: summary.errors.length ? summary.errors : null };
        }
      },
      invariant: async ({ versions }, outcomes) => {
        const active = await db
          .selectFrom("makeMethod")
          .select("version")
          .where("itemId", "=", assemblyId)
          .where("companyId", "=", methodImport.companyId)
          .where("status", "=", "Active")
          .execute();
        // One activation wins, so this round's version is the one Active;
        // the import may only be refused for the version it found Active.
        expect({
          deadlocked: deadlocked(outcomes),
          unexpected: unexpectedRefusals(
            outcomes,
            /only a Draft version can change/
          ),
          activated: succeeded(outcomes).some((name) => name !== "import"),
          active: active.map(({ version }) => version)
        }).toEqual({
          deadlocked: [],
          unexpected: [],
          activated: true,
          active: [expect.toSatisfy((v: number) => versions.includes(v))]
        });
      }
    });
  }
);

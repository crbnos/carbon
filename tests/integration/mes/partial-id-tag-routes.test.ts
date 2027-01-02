// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The gates of the MES partial ID tag write routes, called through the real
// `authorize`: saving and voiding a tag take Log Completed's own gate
// (`jobCompletePermission`), since a tag is evidence of a logged quantity.
// The void also refuses under an ability Block, as every production write does.
// The downloads take a signed-in person: an API key is refused.

import { createHash } from "node:crypto";
import { getSessionFlash } from "@carbon/auth/session.server";
import { loader as pdfLoader } from "@mes/routes/file+/partial-id-tag+/labels[.]pdf";
import { loader as zplLoader } from "@mes/routes/file+/partial-id-tag+/labels[.]zpl";
import { action as voidRoute } from "@mes/routes/x+/partial-id-tag.$id.void";
import { action as saveRoute } from "@mes/routes/x+/partial-id-tags.new";
import {
  type Company,
  createJob,
  seedBatch,
  USER
} from "@tests/helpers/company";
import { callRoute } from "@tests/helpers/route";
import { employeeSession } from "@tests/helpers/session";
import { expect, test } from "@tests/helpers/test";

const MES = { module: "Mes", page: null, level: "View" } as const;
const JOBS = (level: "View" | "Create") =>
  ({ module: "Production", page: "production.jobs", level }) as const;

/** What a route did: where a refused caller is sent and the toast it
 *  carries, or the status and body of its answer. */
async function outcome(run: () => unknown) {
  try {
    const answer = (await run()) as {
      data?: unknown;
      init?: ResponseInit | null;
    };
    return { status: answer.init?.status ?? 200, body: answer.data };
  } catch (thrown) {
    if (!(thrown instanceof Response)) throw thrown;
    const cookie = thrown.headers.get("Set-Cookie")?.split(";")[0] ?? "";
    const flash = await getSessionFlash(
      new Request("http://mes.test", { headers: { Cookie: cookie } })
    );
    return {
      location: thrown.headers.get("Location"),
      toast: flash?.result.message
    };
  }
}

const saveAs = (headers: Record<string, string>) =>
  outcome(() =>
    callRoute(
      saveRoute,
      new Request("http://mes.test/x/partial-id-tags/new", {
        method: "POST",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({})
      })
    )
  );

const voidAs = (headers: Record<string, string>, id: string) =>
  outcome(() =>
    callRoute(
      voidRoute,
      new Request(`http://mes.test/x/partial-id-tag/${id}/void`, {
        method: "POST",
        headers
      }),
      { params: { id } }
    )
  );

/** An Active tag on a job's operation, as a save leaves it. */
async function tagOf(f: Company) {
  const job = await createJob(f, "tags", 1500);
  const tag = await f.db
    .insertInto("partialIdTag")
    .values({
      jobId: job.jobId,
      jobOperationId: job.operationId,
      itemId: f.assemblyId,
      quantity: 1500,
      containerNumber: 1,
      containerCount: 1,
      companyId: f.companyId,
      createdBy: USER
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  return { ...job, tagId: tag.id };
}

const statusOf = (f: Company, id: string) =>
  f.db
    .selectFrom("partialIdTag")
    .select("status")
    .where("id", "=", id)
    .where("companyId", "=", f.companyId)
    .executeTakeFirstOrThrow()
    .then((row) => row.status);

const REFUSED = { location: "/x", toast: "Access Denied" };

test("the save route refuses an operator who may not log a completed quantity", async ({
  company
}) => {
  const { headers } = await employeeSession(company, [MES, JOBS("View")]);

  expect(await saveAs(headers)).toEqual(REFUSED);
});

// Past the gate, the save reads the body: this one is empty.
test("the save route lets an operator who may log a completed quantity through", async ({
  company
}) => {
  const { headers } = await employeeSession(company, [MES, JOBS("Create")]);

  expect(await saveAs(headers)).toEqual({
    status: 400,
    body: { success: false, message: "Invalid partial ID tags" }
  });
});

test("the void route refuses an operator who may not log a completed quantity, and the tag stays Active", async ({
  company
}) => {
  const { tagId } = await tagOf(company);
  const { headers } = await employeeSession(company, [MES, JOBS("View")]);

  expect(await voidAs(headers, tagId)).toEqual(REFUSED);
  expect(await statusOf(company, tagId)).toBe("Active");
});

test("the void route voids for an operator who may log a completed quantity", async ({
  company
}) => {
  const { tagId } = await tagOf(company);
  const { headers } = await employeeSession(company, [MES, JOBS("Create")]);

  expect(await voidAs(headers, tagId)).toEqual({
    status: 200,
    body: { success: true, message: "Tag voided" }
  });
  expect(await statusOf(company, tagId)).toBe("Void");
});

test("the void route refuses an operator without the operation's ability under Block, and the tag stays Active", async ({
  company
}) => {
  const { tagId } = await tagOf(company);
  await seedBatch(company, async (trx) => {
    const processId = `${company.prefix}-process-tags`;
    await trx
      .updateTable("process")
      .set({ requiresAbility: true, abilityPolicy: "Block" })
      .where("id", "=", processId)
      .where("companyId", "=", company.companyId)
      .execute();
    await trx
      .insertInto("ability")
      .values({
        id: `${processId}-ability`,
        processId,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
  });
  const { headers } = await employeeSession(company, [MES, JOBS("Create")]);

  expect(await voidAs(headers, tagId)).toEqual({
    status: 403,
    body: {
      success: false,
      message: expect.stringMatching(/^You need the Assemble tags ability/)
    }
  });
  expect(await statusOf(company, tagId)).toBe("Active");
});

// A download reads the tags as the service role, for an operator without
// Sales access: an API key, which reaches the route with any grant, would
// read every Active tag's customer and job by id. Only a signed-in person
// downloads a tag.
test.for(["pdf", "zpl"] as const)(
  "an API key cannot download partial ID tags, whatever it holds (%s)",
  async (format, { company, db }) => {
    const rawKey = crypto.randomUUID();
    const key = await db
      .insertInto("apiKey")
      .values({
        name: rawKey,
        companyId: company.companyId,
        createdBy: USER,
        keyHash: createHash("sha256").update(rawKey).digest("hex"),
        scopes: JSON.stringify({})
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    await db
      .insertInto("permission")
      .values({
        module: "Purchasing",
        page: null,
        level: "View",
        companyId: company.companyId,
        apiKeyId: key.id,
        createdBy: USER
      })
      .execute();

    const loader = format === "pdf" ? pdfLoader : zplLoader;
    const status = await callRoute(
      loader,
      new Request(
        `http://mes.test/file/partial-id-tag/labels.${format}?ids=tag_1`,
        { headers: { "carbon-key": rawKey } }
      )
    ).then(
      (answer) => (answer as Response).status,
      (thrown) =>
        thrown instanceof Response ? thrown.status : Promise.reject(thrown)
    );

    expect(status).toBe(403);
  }
);

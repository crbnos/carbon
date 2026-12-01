// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  defineRecord,
  faker,
  form,
  type TestFormInput
} from "@carbon/testing/helpers";
import type { nonScrapQuantityValidator } from "@mes/services/models";
import type { jobOperationValidator } from "~/modules/production/production.models";
import { oneOf } from "../made-up.ts";

const newOperation =
  form<TestFormInput<typeof jobOperationValidator>>("job.operation");
const completed =
  form<TestFormInput<typeof nonScrapQuantityValidator>>("operation.quantity");

export interface OperationInput {
  job: { id: string };
  /** The process's name, as the process picker lists it. */
  process: string;
}

/** A job's operation: planned in the ERP, worked in the MES. */
export const operation = defineRecord({
  name: "operation",

  async create({ app, ui, db, company }, input: OperationInput) {
    await app.open(`/x/job/${input.job.id}/details`);
    // Opens an empty operation form in the page; nothing is sent yet.
    await ui.action("job.addOperation").tap();
    await ui.action("operation.showLabor").tap();
    const entered = {
      processId: input.process,
      workCenterId: await oneOf(
        db
          .selectFrom("workCenter")
          .innerJoin(
            "workCenterProcess as does",
            "does.workCenterId",
            "workCenter.id"
          )
          .innerJoin("process", "process.id", "does.processId")
          .where("process.name", "=", input.process)
          .where("workCenter.active", "=", true)
          .where("workCenter.companyId", "=", company.id)
          .select("workCenter.name")
      ),
      description: faker.commerce.productDescription(),
      laborTime: faker.number.int({ min: 1, max: 60 })
    };
    await ui.save(newOperation, entered);
    // The test's job is new, so this is its only operation of the process.
    const made = await db
      .selectFrom("jobOperation")
      .innerJoin("process", "process.id", "jobOperation.processId")
      .where("jobOperation.jobId", "=", input.job.id)
      .where("process.name", "=", input.process)
      .where("jobOperation.companyId", "=", company.id)
      .select("jobOperation.id")
      .executeTakeFirstOrThrow();
    return { id: made.id, entered };
  },

  actions: (operation, { mes, ui }) => ({
    /** Starts its timer, as the operator who is signed in. */
    async start() {
      await mes.open(`/x/operation/${operation.id}`);
      await ui.action("operation.start").tap({ waitForSubmission: true });
    },
    /** Logs `quantity` good parts. */
    async logCompleted(quantity: number) {
      await mes.open(`/x/operation/${operation.id}`);
      await ui.action("operation.logCompleted").tap();
      await ui.save(completed, { quantity });
    }
  }),

  questions: (operation, { db, company }) => ({
    /** What the operation holds of what was `entered`. */
    saved: () =>
      db
        .selectFrom("jobOperation")
        .innerJoin("process", "process.id", "jobOperation.processId")
        .innerJoin("workCenter", "workCenter.id", "jobOperation.workCenterId")
        .where("jobOperation.id", "=", operation.id)
        .where("jobOperation.companyId", "=", company.id)
        .select([
          "process.name as processId",
          "workCenter.name as workCenterId",
          "jobOperation.description",
          "jobOperation.laborTime"
        ])
        .executeTakeFirstOrThrow(),
    /** Its status and how many good parts are logged on it. */
    progress: () =>
      db
        .selectFrom("jobOperation")
        .where("id", "=", operation.id)
        .where("companyId", "=", company.id)
        .select(["status", "quantityComplete"])
        .executeTakeFirstOrThrow(),
    /** Its timers: what each one times, and whether it still runs. */
    timers: async () =>
      (
        await db
          .selectFrom("productionEvent")
          .where("jobOperationId", "=", operation.id)
          .where("companyId", "=", company.id)
          .select(["type", "endTime"])
          .execute()
      ).map(({ type, endTime }) => ({ type, running: endTime === null }))
  })
});

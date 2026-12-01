// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  defineRecord,
  form,
  type TestFormInput
} from "@carbon/testing/helpers";
import type {
  jobCompleteValidator,
  jobValidator
} from "~/modules/production/production.models";
import { laterDate } from "../made-up.ts";

const newJob = form<TestFormInput<typeof jobValidator>>("job");
const completion =
  form<TestFormInput<typeof jobCompleteValidator>>("job.complete");

export interface JobInput {
  /** A part made in house (`replenishmentSystem: "Make"`), by the ID the item picker lists. */
  part: { id: string; readableId: string };
  quantity: number;
}

export const job = defineRecord({
  name: "job",

  async create({ app, ui, db, company }, input: JobInput) {
    await app.open("/x/job/new");
    const entered = {
      itemId: input.part.readableId,
      quantity: input.quantity,
      deadlineType: "Soft Deadline" as const,
      dueDate: laterDate()
    };
    await ui.save(newJob, entered);
    // The test's part is new, so this is its only job.
    const made = await db
      .selectFrom("job")
      .where("itemId", "=", input.part.id)
      .where("companyId", "=", company.id)
      .select(["id", "jobId"])
      .executeTakeFirstOrThrow();
    return { id: made.id, jobId: made.jobId, entered };
  },

  actions: (job, { app, ui }) => ({
    /** Releases the job to the shop floor. A job needs an operation first. */
    async release() {
      await app.open(`/x/job/${job.id}/details`);
      await ui.action("job.release").tap();
      await ui.dialog("job.release").submit();
    },
    /** Completes the job, putting `quantity` of the part in stock. */
    async complete(quantity: number) {
      await app.open(`/x/job/${job.id}/details`);
      await ui.action("job.complete").tap();
      await ui.save(completion, { quantityComplete: quantity });
    },
    async cancel() {
      await app.open(`/x/job/${job.id}/details`);
      await ui.action("job.cancel").tap();
      await ui.dialog("job.cancel").submit();
    }
  }),

  questions: (job, { db, company }) => ({
    /** What the job holds of what was `entered`. */
    saved: () =>
      db
        .selectFrom("job")
        .innerJoin("item", "item.id", "job.itemId")
        .where("job.id", "=", job.id)
        .where("job.companyId", "=", company.id)
        .select([
          "item.readableId as itemId",
          "job.quantity",
          "job.deadlineType",
          "job.dueDate"
        ])
        .executeTakeFirstOrThrow(),
    /** The job's status and how much of it is done. */
    progress: () =>
      db
        .selectFrom("job")
        .where("id", "=", job.id)
        .where("companyId", "=", company.id)
        .select(["status", "quantity", "quantityComplete"])
        .executeTakeFirstOrThrow()
  })
});

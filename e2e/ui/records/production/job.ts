// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  defineRecord,
  form,
  row,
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
    const made = await row(
      db
        .from("job")
        .select("id, jobId")
        .eq("itemId", input.part.id)
        .eq("companyId", company.id)
    );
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
    async saved() {
      const found = await row(
        db
          .from("job")
          .select(
            "quantity, deadlineType, dueDate, item!job_itemId_fkey(readableId)"
          )
          .eq("id", job.id)
          .eq("companyId", company.id)
      );
      return {
        itemId: found.item?.readableId,
        quantity: found.quantity,
        deadlineType: found.deadlineType,
        dueDate: found.dueDate
      };
    },
    /** The job's status and how much of it is done. */
    progress: () =>
      row(
        db
          .from("job")
          .select("status, quantity, quantityComplete")
          .eq("id", job.id)
          .eq("companyId", company.id)
      )
  })
});

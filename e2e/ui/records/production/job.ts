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

const newJob = form<TestFormInput<typeof jobValidator>>("job.form");
const completion =
  form<TestFormInput<typeof jobCompleteValidator>>("job.completeDialog");

export interface JobInput {
  /** A part made in house (`replenishmentSystem: "Make"`), by the ID the item picker lists. */
  part: { id: string; readableId: string };
  quantity: number;
}

export const job = defineRecord({
  name: "job",

  async create({ app, ui, db, company }, input: JobInput) {
    await app.open("/x/job/new");
    await ui.save(newJob, {
      itemId: input.part.readableId,
      quantity: input.quantity
    });
    // The test's part is new, so this is its only job.
    const made = await row(
      db
        .from("job")
        .select("id, jobId")
        .eq("itemId", input.part.id)
        .eq("companyId", company.id)
    );
    return { id: made.id, jobId: made.jobId };
  },

  actions: (job, { app, ui }) => ({
    /** Releases the job to the shop floor. A job needs an operation first. */
    async release() {
      await app.open(`/x/job/${job.id}/details`);
      await ui.action("job.release").tap();
      await ui.within("job.releaseDialog").submit();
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
      await ui.within("job.cancelDialog").submit();
    }
  }),

  questions: (job, { db, company }) => ({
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

// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { getRegistryId } from "@carbon/testing";
import { defineRecord, row } from "@carbon/testing/helpers";

export interface JobInput {
  /** A part made in house (`replenishmentSystem: "Make"`), by the ID the item picker lists. */
  part: { id: string; readableId: string };
  quantity: number;
}

export const job = defineRecord({
  name: "job",

  async create({ app, ui, db, company }, input: JobInput) {
    await app.open("/x/job/new");
    await ui.fill({ itemId: input.part.readableId, quantity: input.quantity });
    await ui.submit();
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
    /** Adds an operation done by `process` (its name, as the process picker lists it). */
    async addOperation(operation: { process: string }) {
      await app.open(`/x/job/${job.id}/details`);
      // Opens an empty operation form in the page; nothing is sent yet.
      await ui.action(getRegistryId("job.addOperation")).tap();
      const form = ui.form(getRegistryId("job.operationForm"));
      await form.fill({ processId: operation.process });
      await form.submit();
    },
    /** Releases the job to the shop floor. A job needs an operation first. */
    async release() {
      await app.open(`/x/job/${job.id}/details`);
      await ui.action(getRegistryId("job.release")).tap();
      await ui.dialog(getRegistryId("job.releaseDialog")).submit();
    },
    /** Completes the job, putting `quantity` of the part in stock. */
    async complete(quantity: number) {
      await app.open(`/x/job/${job.id}/details`);
      await ui.action(getRegistryId("job.complete")).tap();
      const dialog = ui.dialog(getRegistryId("job.completeDialog"));
      await dialog.fill({ quantityComplete: quantity });
      await dialog.submit();
    },
    async cancel() {
      await app.open(`/x/job/${job.id}/details`);
      await ui.action(getRegistryId("job.cancel")).tap();
      await ui.dialog(getRegistryId("job.cancelDialog")).submit();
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

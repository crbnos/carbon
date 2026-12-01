// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  defineRecord,
  form,
  row,
  rows,
  type TestFormInput
} from "@carbon/testing/helpers";
import type { nonScrapQuantityValidator } from "@mes/services/models";
import type { jobOperationValidator } from "~/modules/production/production.models";

const newOperation =
  form<TestFormInput<typeof jobOperationValidator>>("job.operationForm");
const completed = form<TestFormInput<typeof nonScrapQuantityValidator>>(
  "operation.quantityDialog"
);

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
    await ui.save(newOperation, { processId: input.process });
    const made = await row(
      db
        .from("jobOperation")
        .select("id, process!inner(name)")
        .eq("jobId", input.job.id)
        .eq("process.name", input.process)
        .eq("companyId", company.id)
    );
    return { id: made.id };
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
    /** Its status and how many good parts are logged on it. */
    progress: () =>
      row(
        db
          .from("jobOperation")
          .select("status, quantityComplete")
          .eq("id", operation.id)
          .eq("companyId", company.id)
      ),
    /** Its timers: what each one times, and whether it still runs. */
    timers: async () =>
      (
        await rows(
          db
            .from("productionEvent")
            .select("type, endTime")
            .eq("jobOperationId", operation.id)
            .eq("companyId", company.id)
        )
      ).map(({ type, endTime }) => ({ type, running: endTime === null }))
  })
});

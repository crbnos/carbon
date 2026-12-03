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

const newOperation =
  form<TestFormInput<typeof jobOperationValidator>>("job.operation");
const completed =
  form<TestFormInput<typeof nonScrapQuantityValidator>>("operation.quantity");

export interface OperationInput {
  job: { id: string };
  /** Where it is done, and the process done there, as their pickers list them
   *  (`carbon.setup.workCenter()`). */
  workCenter: { name: string; process: string };
}

/** A date as the app writes it: "Dec 5, 2026". */
const DATE = "[A-Z][a-z]{2} \\d{1,2}, \\d{4}";

/** A job's operation: planned in the ERP, worked in the MES. */
export const operation = defineRecord({
  name: "operation",

  async create({ app, ui }, input: OperationInput) {
    await app.goto(`/x/job/${input.job.id}/details`);
    // Opens an empty operation form in the page; nothing is sent yet.
    await ui.action("job.addOperation").tap();
    await ui.action("operation.showLabor").tap();
    const entered = await ui.save(newOperation, {
      processId: input.workCenter.process,
      workCenterId: input.workCenter.name,
      description: faker.commerce.productDescription(),
      laborTime: faker.number.int({ min: 1, max: 60 })
    });
    return { job: input.job, entered };
  },

  actions: (operation, { app, ui }) => {
    const jobPage = `/x/job/${operation.job.id}/details`;
    /** The MES's page of it, from the link on its job. */
    const openInMes = async () => {
      await app.goto(jobPage);
      await ui
        .line(operation.entered.description ?? "")
        .action("operation.openInMes")
        .tap({ waitForPage: true });
    };
    return {
      /** Starts its timer, as the operator who is signed in. */
      async start() {
        await openInMes();
        await ui.action("operation.start").tap({ waitForSubmission: true });
      },
      /** Logs `quantity` good parts. */
      async logCompleted(quantity: number) {
        await openInMes();
        await ui.action("operation.logCompleted").tap();
        await ui.save(completed, { quantity });
      },
      /** Completes the batch it is in, with what each job made. */
      async completeBatch(
        made: { job: { readableId: string }; quantity: number }[]
      ) {
        await openInMes();
        await ui.press("Complete batch");
        for (const { job, quantity } of made)
          await ui.enter(job.readableId, "Quantity", quantity);
        await ui.press("Complete Batch", { saves: true });
      },
      /** What its pages must show. */
      assert: {
        /** Its line on the job shows the day it is projected to finish
         *  (once the job is released and scheduled), and whether that is
         *  later than the day it must be done by. */
        async isProjected({ behindTarget }: { behindTarget: boolean }) {
          await app.goto(jobPage);
          await ui
            .line(operation.entered.description ?? "")
            .sees(
              behindTarget
                ? new RegExp(`^Projected ${DATE}, behind target by \\d+ days?$`)
                : new RegExp(`^Projected ${DATE}$`)
            );
        },
        /** Its form on the job shows what was `entered`. */
        async matchesEntered() {
          await app.goto(jobPage);
          await ui.named(operation.entered.description ?? "").click();
          await ui.action("operation.showLabor").tap();
          await ui.form("job.operation").shows(operation.entered);
        },
        /** What its MES page says of its timer and the good parts logged. */
        async hasProgressInMes(progress: { timer: RegExp; completed: string }) {
          await openInMes();
          await ui.sees(progress.timer);
          await ui.sees(progress.completed);
        }
      }
    };
  }
});

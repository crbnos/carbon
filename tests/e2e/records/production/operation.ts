// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  defineRecord,
  expect,
  faker,
  form,
  type TestFormInput
} from "@carbon/testing/helpers";
import type {
  issueValidator,
  nonScrapQuantityValidator
} from "@mes/services/models";
import type { jobOperationValidator } from "~/modules/production/production.models";
import type { operationStepValidator } from "~/modules/shared/shared.models";

const newOperation =
  form<TestFormInput<typeof jobOperationValidator>>("job.operation");
const newStep =
  form<TestFormInput<typeof operationStepValidator>>("operation.step");
const issued = form<TestFormInput<typeof issueValidator>>("operation.issue");
const completed =
  form<TestFormInput<typeof nonScrapQuantityValidator>>("operation.quantity");

/** A file as a person picks it from their computer. */
type File = { name: string; mimeType: string; buffer: Buffer };

export interface OperationInput {
  job: { id: string };
  /** Where it is done, and the process done there, as their pickers list them
   *  (`carbon.setup.workCenter()`). */
  workCenter: { name: string; process: string };
  /** What kind of work it is; an Assembly is worked step by step in the MES. */
  operationType?: "Assembly";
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
      operationType: input.operationType,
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
      /** Issues `quantity` of a material to it, from wherever the MES takes it. */
      async issue(part: { readableId: string }, quantity: number) {
        await openInMes();
        await ui.press(`Issue ${part.readableId}`);
        await ui.save(issued, { quantity });
      },
      /** Issues `quantity` of a batch material from the lot brought to it,
       *  which its dialog offers first. */
      async issueLot(part: { readableId: string }, quantity: number) {
        await openInMes();
        await ui.press(`Issue ${part.readableId}`);
        await ui.in("dialog").type("Quantity 1", quantity);
        // What it says of the lot shows for a moment only: the test reads it
        // as soon as the press lands.
        await ui.in("dialog").press("Issue");
      },
      /** Logs `quantity` good parts. */
      async logCompleted(quantity: number) {
        await openInMes();
        await ui.action("operation.logCompleted").tap();
        await ui.save(completed, { quantity });
      },
      /** Adds a step named `name` to it, with `image` as its one slide and
       *  the `parts` of its materials put in at it. */
      async addStep({
        name,
        image,
        parts = []
      }: {
        name: string;
        image: File;
        parts?: { readableId: string; entered: { name?: string } }[];
      }) {
        await app.goto(jobPage);
        await ui.named(operation.entered.description ?? "").click();
        await ui.press("Steps");
        await ui.press("Add Step");
        await ui.form("operation.step").attach("Add Slide", image);
        for (const part of parts) {
          await ui.press("Add parts");
          await ui.press(`${part.readableId} ${part.entered.name}`);
        }
        await ui.save(newStep, { name });
        await ui.sees(name);
      },
      /** Marks the current step of the current unit done, in the MES's
       *  assembly view. */
      async markStepDone() {
        await openInMes();
        await ui.press("Mark done", { saves: true });
      },
      /** Marks it done in the MES, whatever is still to make. */
      async finish() {
        await openInMes();
        await ui.press("More actions");
        await ui.press("Mark as Done");
        await ui.form("operation.quantity").submit();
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
        /** Its MES page shows the step's slide, which opens full size and closes. */
        async showsStepImageInMes(step: string) {
          await openInMes();
          await ui.sees(step);
          await ui.press("Reference image 1");
          await ui.in("dialog").press("Close");
          await expect(ui.in("dialog").named("Close")).toHaveCount(0);
        },
        /** Logging `quantity` good parts in the MES is refused with `refusal`,
         *  and nothing is logged. */
        async refusesToLogCompleted(quantity: number, refusal: RegExp) {
          await openInMes();
          await ui.action("operation.logCompleted").tap();
          await ui.save(completed, { quantity });
          await ui.sees(refusal);
          await openInMes();
          await ui.sees(/^0 of \d+$/);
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

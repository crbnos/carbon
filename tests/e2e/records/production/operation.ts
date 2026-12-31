// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  any,
  expect,
  faker,
  form,
  type Made,
  type RecordContext,
  TestRecord,
  type TestFormInput
} from "@carbon/testing/helpers";
import type {
  issueValidator,
  materialRequestValidator,
  nonScrapQuantityValidator,
  scrapQuantityValidator
} from "@mes/services/models";
import type { jobOperationValidator } from "~/modules/production/production.models";
import type { operationStepValidator } from "~/modules/shared/shared.models";
import { mesPage } from "../../context.ts";

const newOperation =
  form<TestFormInput<typeof jobOperationValidator>>("job.operation");
const newStep =
  form<TestFormInput<typeof operationStepValidator>>("operation.step");
const issued = form<TestFormInput<typeof issueValidator>>("operation.issue");
const completed =
  form<TestFormInput<typeof nonScrapQuantityValidator>>("operation.quantity");
const scrapped =
  form<TestFormInput<typeof scrapQuantityValidator>>("operation.quantity");
const requested =
  form<TestFormInput<typeof materialRequestValidator>>("materialRequest");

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

async function create({ app, ui }: RecordContext, input: OperationInput) {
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
}

/** A job's operation: planned in the ERP, worked in the MES. */
export class Operation extends TestRecord<Made<typeof create>> {
  static readonly recordName = "operation";
  static readonly create = create;

  private get jobPage() {
    return `/x/job/${this.made.job.id}/details`;
  }

  /** The MES's page of it, from the link on its job. */
  private async openInMes() {
    await this.app.goto(this.jobPage);
    await this.ui
      .line(this.made.entered.description ?? "")
      .action("operation.openInMes")
      .tap({ waitForPage: true });
  }

  /** The link its traveler's Start code holds, for a `type` timer. */
  async startLink(type: "Setup" | "Labor" | "Machine") {
    await this.openInMes();
    const id = await this.ui.recordId("operation");
    return mesPage(`/x/start/${id}?type=${type}`);
  }

  /** The link its traveler's Complete code holds. */
  async endLink() {
    await this.openInMes();
    const id = await this.ui.recordId("operation");
    return mesPage(`/x/end/${id}`);
  }

  /** Starts its timer with Start, as the operator who is signed in. */
  async start() {
    await this.openInMes();
    await this.ui.action("operation.start").tap({ waitForSubmission: true });
    await this.ui.sees(/^(Setup|Labor|Machine) running/);
  }

  /** Issues `quantity` of a material to it, from wherever the MES takes it. */
  async issue(part: { readableId: string }, quantity: number) {
    await this.openInMes();
    await this.ui.press(`Issue ${part.readableId}`);
    await this.ui.save(issued, { quantity });
  }

  /** Issues `quantity` of a batch material from the lot brought to it,
   *  which its dialog offers first. */
  async issueLot(part: { readableId: string }, lot: string, quantity: number) {
    await this.openInMes();
    await this.ui.press(`Issue ${part.readableId}`);
    // Picking the lot fills the quantity. Wait for it before typing a part.
    await this.ui.in("dialog").sees(lot);
    await this.ui.in("dialog").type("Quantity 1", quantity);
    // What it says of the lot shows for a moment only: the test reads it
    // as soon as the press lands.
    await this.ui.in("dialog").press("Issue");
  }

  /** Asks the line feeder for `quantity` of a part, as the operator does
   *  from the operation's More actions. */
  async requestMaterial(part: { readableId: string }, quantity: number) {
    await this.openInMes();
    await this.ui.press("More actions");
    await this.ui.press("Need material");
    await this.ui.in("dialog").press(part.readableId);
    await this.ui.save(requested, { quantity });
    await this.ui.sees("Material requested");
  }

  /** Logs `quantity` good parts. */
  async logCompleted(quantity: number) {
    await this.openInMes();
    await this.ui.action("operation.logCompleted").tap();
    await this.ui.save(completed, { quantity });
  }

  /** Logs the unit in hand as a good part: a serial part is logged one
   *  unit at a time, and its dialog takes no quantity. */
  async logCompletedUnit() {
    await this.openInMes();
    await this.ui.action("operation.logCompleted").tap();
    await this.ui.form("operation.quantity").submit();
  }

  /** Logs `quantity` scrapped, for any of the company's scrap reasons. Under a
   *  scrap approval rule the dialog stays open, asking for an approver. */
  async logScrapped(quantity: number) {
    await this.openInMes();
    await this.ui.press("More actions");
    await this.ui.press("Scrap");
    await this.ui.save(scrapped, { quantity, scrapReasonId: any });
  }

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
    const { ui } = this;
    await this.app.goto(this.jobPage);
    await ui.named(this.made.entered.description ?? "").click();
    await ui.press("Steps");
    await ui.press("Add Step");
    await ui.form("operation.step").attach("Add Slide", image);
    for (const part of parts) {
      await ui.press("Add parts");
      await ui.press(`${part.readableId} ${part.entered.name}`);
    }
    await ui.save(newStep, { name });
    await ui.sees(name);
  }

  /** Marks the last step of a unit done in a multi-unit assembly, where
   *  `made` of its units ("0/2") are finished so far. */
  async markStepDone(made: string) {
    await this.openInMes();
    await this.ui.sees(made);
    await this.ui.press("Mark done", { saves: true });
    // Saving the step starts a second save for the unit. Leaving the MES
    // before that save finishes can cancel the material issue. The count then
    // moves on, or the page leaves the finished operation. The save's message
    // is no sign of it: a live reload can drop it.
    await this.ui.lacks(made);
    await this.ui.idle();
  }

  /** Marks it done in the MES, whatever is still to make. */
  async finish() {
    await this.openInMes();
    await this.ui.press("More actions");
    await this.ui.press("Mark as Done");
    await this.ui.form("operation.quantity").submit();
  }

  /** Completes the batch it is in, with what each job made. */
  async completeBatch(
    made: { job: { readableId: string }; quantity: number }[]
  ) {
    await this.openInMes();
    await this.ui.press("Complete batch");
    for (const { job, quantity } of made)
      await this.ui.enter(job.readableId, "Quantity", quantity);
    await this.ui.press("Complete Batch", { saves: true });
  }

  /** What its pages must show. */
  readonly assert = {
    /** Its line on the job shows the day it is projected to finish
     *  (once the job is released and scheduled), and whether that is
     *  later than the day it must be done by. */
    isProjected: async ({ behindTarget }: { behindTarget: boolean }) => {
      await this.app.goto(this.jobPage);
      await this.ui
        .line(this.made.entered.description ?? "")
        .sees(
          behindTarget
            ? new RegExp(`^Projected ${DATE}, behind target by \\d+ days?$`)
            : new RegExp(`^Projected ${DATE}$`)
        );
    },
    /** Its form on the job shows what was `entered`. */
    matchesEntered: async () => {
      await this.app.goto(this.jobPage);
      await this.ui.named(this.made.entered.description ?? "").click();
      await this.ui.action("operation.showLabor").tap();
      await this.ui.form("job.operation").shows(this.made.entered);
    },
    /** Its MES page shows the step's slide, which opens full size and closes. */
    showsStepImageInMes: async (step: string) => {
      const { ui } = this;
      await this.openInMes();
      await ui.sees(step);
      await ui.press("Reference image 1");
      await ui.in("dialog").press("Close");
      await expect(ui.in("dialog").named("Close")).toHaveCount(0);
    },
    /** Logging `quantity` good parts in the MES is refused with `refusal`,
     *  and nothing is logged. */
    refusesToLogCompleted: async (quantity: number, refusal: RegExp) => {
      const { ui } = this;
      await this.openInMes();
      await ui.action("operation.logCompleted").tap();
      await ui.save(completed, { quantity });
      await ui.sees(refusal);
      await this.openInMes();
      await ui.sees(/^0 of \d+$/);
    },
    /** What its MES page says of its timer and the good parts logged. */
    hasProgressInMes: async (progress: {
      timer?: RegExp;
      completed: string;
    }) => {
      await this.openInMes();
      if (progress.timer) await this.ui.sees(progress.timer);
      await this.ui.sees(progress.completed);
    }
  };
}

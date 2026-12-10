// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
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
  nonScrapQuantityValidator
} from "@mes/services/models";
import type { methodCommitMessageValidator } from "~/modules/items/items.models";

const commit =
  form<TestFormInput<typeof methodCommitMessageValidator>>("method.commit");
const issued = form<TestFormInput<typeof issueValidator>>("operation.issue");
const completed =
  form<TestFormInput<typeof nonScrapQuantityValidator>>("operation.quantity");

/**
 * Saves the method editor's changes as one revision, through its review: the
 * editor keeps every edit in a draft until then.
 */
export async function saveMethod(ui: RecordContext["ui"]) {
  await ui.press("Review & Save");
  await ui.save(commit, { message: faker.lorem.sentence() });
  // A refused save keeps the review open; a saved one closes it.
  await ui.lacks("Review Changes");
}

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
  const description = faker.commerce.productDescription();
  // A new operation asks for what it is first; the rest is set on its row.
  await ui.press("Add Operation");
  await ui.choose("Process", input.workCenter.process);
  await ui.type("Description", description);
  if (input.operationType)
    await ui.choose("Operation Type", input.operationType);
  await ui.press("Add");
  const laborTime = faker.number.int({ min: 1, max: 60 });
  await ui.named(description).click();
  const row = ui.line(description);
  await row.choose("Work Center", input.workCenter.name);
  await row.type("Labor Time", laborTime);
  await saveMethod(ui);
  return {
    job: input.job,
    entered: {
      processId: input.workCenter.process,
      operationType: input.operationType,
      workCenterId: input.workCenter.name,
      description,
      laborTime
    }
  };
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
      .line(this.made.entered.description)
      .action("operation.openInMes")
      .tap({ waitForPage: true });
  }

  /** Starts its timer, as the operator who is signed in: the MES starts it on
   *  the first open of an operation no one has clocked time on, Labor for the
   *  labor time it plans. */
  async start() {
    await this.openInMes();
    await this.ui.sees(/^Labor running/);
  }

  /** Starts its timer with Start, for an operation its first open does not
   *  start: one in a batch. */
  async pressStart() {
    await this.openInMes();
    await this.ui.action("operation.start").tap({ waitForSubmission: true });
  }

  /** Issues `quantity` of a material to it, from wherever the MES takes it. */
  async issue(part: { readableId: string }, quantity: number) {
    await this.openInMes();
    await this.ui.press(`Issue ${part.readableId}`);
    await this.ui.save(issued, { quantity });
  }

  /** Issues `quantity` of a batch material from the lot brought to it,
   *  which its dialog offers first. */
  async issueLot(part: { readableId: string }, quantity: number) {
    await this.openInMes();
    await this.ui.press(`Issue ${part.readableId}`);
    await this.ui.in("dialog").type("Quantity 1", quantity);
    // What it says of the lot shows for a moment only: the test reads it
    // as soon as the press lands.
    await this.ui.in("dialog").press("Issue");
  }

  /** Logs `quantity` good parts. */
  async logCompleted(quantity: number) {
    await this.openInMes();
    await this.ui.action("operation.logCompleted").tap();
    await this.ui.save(completed, { quantity });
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
    const description = this.made.entered.description;
    const operation = ui.line(description);
    await ui.named(description).click();
    await operation.press("Add Step");
    await ui.type("Name", name);
    await ui.press("Add");
    // A step is a line inside its operation's line.
    const step = operation.in("listitem", { holding: name });
    await operation.named(name).click();
    await step.attach("Add Slide", image);
    for (const part of parts) {
      await step.press("Add parts");
      await step.press(`${part.readableId} ${part.entered.name}`);
    }
    await saveMethod(ui);
    await ui.sees(name);
  }

  /** Marks the current step of the current unit done, in the MES's
   *  assembly view. */
  async markStepDone() {
    await this.openInMes();
    await this.ui.press("Mark done", { saves: true });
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
        .line(this.made.entered.description)
        .sees(
          behindTarget
            ? new RegExp(`^Projected ${DATE}, behind target by \\d+ days?$`)
            : new RegExp(`^Projected ${DATE}$`)
        );
    },
    /** Its form on the job shows what was `entered`. */
    matchesEntered: async () => {
      await this.app.goto(this.jobPage);
      const { description } = this.made.entered;
      await this.ui.named(description).click();
      await this.ui.line(description).shows(this.made.entered);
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
      timer: RegExp;
      completed: string;
    }) => {
      await this.openInMes();
      await this.ui.sees(progress.timer);
      await this.ui.sees(progress.completed);
    }
  };
}

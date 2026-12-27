// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  expect,
  form,
  type Made,
  type RecordContext,
  TestRecord,
  type TestFormInput
} from "@carbon/testing/helpers";
import type {
  bulkJobValidator,
  jobCompleteValidator,
  jobValidator
} from "~/modules/production/production.models";
import {
  addMethodPart,
  type MethodPart,
  openMethod,
  saveMethod,
  selectRow
} from "../items/method.ts";
import { laterDate } from "../made-up.ts";

export const newJob = form<TestFormInput<typeof jobValidator>>("job");
const completion =
  form<TestFormInput<typeof jobCompleteValidator>>("job.complete");

export interface JobInput {
  /** A part made in house (`replenishmentSystem: "Make"`), by the ID the item picker lists. */
  part: { readableId: string };
  quantity: number;
  /** The day it must be done by; a later date if not said. */
  dueDate?: string;
}

async function create({ app, ui }: RecordContext, input: JobInput) {
  await app.goto("/x/job/new");
  const entered = await ui.save(newJob, {
    itemId: input.part.readableId,
    quantity: input.quantity,
    deadlineType: "Soft Deadline",
    dueDate: input.dueDate ?? laterDate()
  });
  return {
    id: await ui.recordId("job"),
    /** As lists name it. */
    readableId: await ui.title(),
    entered
  };
}

export class Job extends TestRecord<Made<typeof create>> {
  static readonly recordName = "job";
  static readonly create = create;

  private get page() {
    return `/x/job/${this.made.id}/details`;
  }

  /** Adds `quantity` of a part from stock to what one of the job takes,
   *  used at the one operation described `operation`, or at none: the job
   *  issues those at its first. */
  async addMaterial(input: {
    part: MethodPart;
    quantity: number;
    operation?: string;
  }) {
    await this.app.goto(this.page);
    await addMethodPart(this.ui, input);
  }

  /** Sets the labor time of each operation on its method, then saves every
   *  change as one revision. */
  async retimeOperations(
    times: {
      operation: { entered: { description: string } };
      laborTime: number;
    }[]
  ) {
    const { ui } = this;
    await this.app.goto(this.page);
    await openMethod(ui);
    for (const { operation, laborTime } of times) {
      await selectRow(ui, operation.entered.description);
      await ui.type("Labor", laborTime);
    }
    await saveMethod(ui);
  }

  /** Releases the job to the shop floor. A job needs an operation first. */
  async release() {
    await this.app.goto(this.page);
    await this.ui.action("job.release").tap();
    await this.ui.dialog("job.release").submit();
  }

  /** Completes the job, putting `quantity` of the part in stock. */
  async complete(quantity: number) {
    await this.app.goto(this.page);
    await this.ui.action("job.complete").tap();
    await this.ui.save(completion, { quantityComplete: quantity });
  }

  async cancel() {
    await this.app.goto(this.page);
    await this.ui.action("job.cancel").tap();
    await this.ui.dialog("job.cancel").submit();
  }

  /** What its pages must show. */
  readonly assert = {
    /** The job's page shows what was `entered`. */
    matchesEntered: async () => {
      await this.app.goto(this.page);
      const { itemId, quantity, deadlineType, dueDate } = this.made.entered;
      await this.ui
        .properties()
        .sees(itemId, String(quantity), deadlineType, dueDate);
    },
    /** Its materials list `part`, with what it was swapped in for. */
    takes: async (
      part: { readableId: string },
      substitutedFor?: { readableId: string }
    ) => {
      await this.app.goto(`/x/job/${this.made.id}/materials`);
      await this.ui.sees(
        part.readableId,
        substitutedFor &&
          new RegExp(`substituted from ${substitutedFor.readableId}$`)
      );
    },
    hasStatus: async (status: string) => {
      await this.app.goto(this.page);
      await this.ui.status().sees(status);
    },
    /** The Operations board has a card for it. */
    isOnTheOperationsBoard: async () => {
      await this.app.goto(
        `/x/priority/operations?search=${this.made.readableId}`
      );
      await this.ui.in("main").sees(this.made.readableId);
    },
    /** The Dates board has a card for it on its due date. */
    isOnTheDatesBoard: async () => {
      await this.app.goto(
        `/x/priority/dates?view=month&date=${this.made.entered.dueDate}&search=${this.made.readableId}`
      );
      await this.ui.in("main").sees(this.made.readableId);
    },
    /** The Forecast, regenerated, has a bar for it. */
    isOnTheForecast: async () => {
      await this.app.goto("/x/scheduling/forecast");
      await this.ui.press("Regenerate", { saves: true });
      await expect(this.ui.named(this.made.readableId)).toBeVisible();
    },
    /** Its best case, were it put first in its location's schedule,
     *  gives the day it would finish. */
    hasBestCase: async () => {
      const { ui } = this;
      await this.app.goto(this.page);
      await ui.press(`Actions for ${this.made.readableId}`);
      await ui.press("Best case…");
      await ui
        .in("dialog")
        .sees("Best case projection", /^[A-Z][a-z]{2} \d{1,2}, \d{4}$/);
    },
    /** Its page offers no way to complete it. */
    cannotBeCompleted: async () => {
      await this.app.goto(this.page);
      await expect(this.ui.action("job.complete").locator).toBeDisabled();
    },
    /** Its release is held back, naming the materials with no storage
     *  unit to draw them from. */
    cannotReleaseWithout: async (materials: string[]) => {
      await this.app.goto(this.page);
      await this.ui.action("job.release").tap();
      const dialog = this.ui.dialog("job.release");
      await dialog.sees("Missing Storage Units", ...materials);
      await expect(dialog.action("submit").locator).toBeDisabled();
    }
  };
}

const newJobs = form<TestFormInput<typeof bulkJobValidator>>("job.bulk");

async function createBulkJobs(
  { app, ui }: RecordContext,
  {
    part,
    ...input
  }: {
    part: { id: string; readableId: string };
    totalQuantity: number;
    quantityPerJob: number;
    dueDateOfFirstJob: string;
    dueDateOfLastJob: string;
  }
) {
  await app.goto("/x/job/new");
  await ui.press("Many Jobs");
  await ui.save(newJobs, {
    itemId: part.readableId,
    // A job with no deadline has no due date to give.
    deadlineType: "Soft Deadline",
    ...input
  });
  return { part };
}

/** Several jobs for one part, made at once. */
export class BulkJobs extends TestRecord<Made<typeof createBulkJobs>> {
  static readonly recordName = "bulkJobs";
  static readonly create = createBulkJobs;

  readonly assert = {
    /** The list shows one job due on each date for the part. */
    areDue: async (dates: string[]) => {
      await this.app.goto(
        `/x/production/jobs?filter=itemId:eq:${this.made.part.id}`
      );
      await this.ui.sees(...dates);
    }
  };
}

async function createReworkJob(
  { app, ui }: RecordContext,
  { part, serial }: { part: { readableId: string }; serial: string }
) {
  await app.goto("/x/job/new");
  await ui.press("Rework");
  const rework = ui.form("job.rework");
  await rework.choose("Item", part.readableId);
  await rework.press("Add unit");
  await rework.choose("Serial or lot", serial);
  await rework.submit();
  return {
    id: await ui.recordId("job"),
    readableId: await ui.title(),
    serial
  };
}

/** A job that reworks a serial already in stock. */
export class ReworkJob extends TestRecord<Made<typeof createReworkJob>> {
  static readonly recordName = "reworkJob";
  static readonly create = createReworkJob;

  readonly assert = {
    /** Its page marks it a rework job and lists the serial it takes. */
    reworks: async () => {
      await this.app.goto(`/x/job/${this.made.id}/details`);
      await this.ui.sees("Rework", "Units to rework", this.made.serial);
    }
  };
}

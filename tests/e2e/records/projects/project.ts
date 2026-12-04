// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  any,
  bindRecord,
  expect,
  faker,
  form,
  type Made,
  type RecordContext,
  TestRecord,
  type TestFormInput,
  unique
} from "@carbon/testing/helpers";
import type { projectValidator } from "~/modules/projects/projects.models";
import { laterDate } from "../made-up.ts";
import { Job, type JobInput, newJob } from "../production/job.ts";

const details = form<TestFormInput<typeof projectValidator>>("project");

/** `template` starts the plan from a MIL-STD-881F appendix, as the Copy
 *  from list names it ("MIL-STD-881F Appendix B"). A `customer`'s project
 *  is work for them: its cost waits in Project WIP until a contract bills it. */
async function create(
  { app, ui }: RecordContext,
  input: { template?: string; customer?: { name: string } } = {}
) {
  await app.goto("/x/projects/new");
  const name = unique(faker.commerce.productName());
  if (input.template) {
    // Typed first: the empty Name, left, says it is required and pushes
    // the fold's toggle from under the click.
    await ui.type("Name", name);
    await ui.press("Start from a copy");
    await ui.choose("Copy from", input.template);
  }
  // The cost treatment stays No project accounting: what posts where is
  // beside the plan. A new company has no customer to pick.
  const entered = await ui.save(details, {
    name,
    // Unique in the company: faker starts each test from the same seed.
    identifier: unique("P").replace(" ", "").slice(0, 6),
    ...(input.customer && {
      costTreatment: "Contract",
      customerId: input.customer.name
    }),
    ownerId: any
  });
  return { id: await ui.recordId("project"), entered };
}

/** A project, its plan a tree of elements numbered as a WBS. */
export class Project extends TestRecord<Made<typeof create>> {
  static readonly recordName = "project";
  static readonly create = create;

  // The plan numbers its elements in the order they are made.
  private elements = 0;

  private get plan() {
    return `/x/project/${this.made.id}/elements?layout=list`;
  }

  /** Opens the element named so from the plan. */
  private async openElement(name: string) {
    await this.app.goto(this.plan);
    await this.ui.press(name);
  }

  private async openWbsMenu() {
    await this.app.goto(this.plan);
    await this.ui.press("WBS options");
  }

  /** Types `code` as the element's WBS code, which pins it. */
  async setWbsCode(element: string, code: string) {
    await this.openElement(element);
    await this.ui.named(/^(Edit|Add) WBS code/).click();
    await this.ui.type("WBS code", code);
  }

  /** Unpins the codes of the element and everything under it. */
  async renumber(element: string) {
    await this.openElement(element);
    await this.ui.press("More options");
    await this.ui.press("Renumber WBS", { saves: true });
  }

  /** Pins every code the plan derives. */
  async pinWbsCodes() {
    await this.openWbsMenu();
    await this.ui.press("Pin WBS codes");
    await this.ui.press("Pin", { saves: true });
  }

  async exportCsv() {
    await this.openWbsMenu();
    return this.ui.download("Export CSV");
  }

  async exportMsProject() {
    await this.openWbsMenu();
    return this.ui.download("Export MS Project XML");
  }

  /** Picks `csv` in Import CSV; the preview is then on the page. */
  async previewImport(csv: string) {
    await this.openWbsMenu();
    await this.ui.press("Import CSV");
    await this.ui.upload("CSV file", {
      name: "wbs.csv",
      mimeType: "text/csv",
      text: csv
    });
  }

  /** Applies the import the preview shows. */
  async applyImport() {
    await this.ui.press("Apply", { saves: true });
  }

  /** Adds a task at the top of the plan, which takes charges. */
  async addTask() {
    const { ui } = this;
    await this.app.goto(this.plan);
    await ui.press("New Element");
    await ui.press("Task");
    const name = unique(faker.hacker.ingverb());
    await ui.type("Title", name);
    await ui.press("Create element", { saves: true });
    this.elements += 1;
    return {
      name,
      /** As the task pickers list it. */
      readableId: `${this.made.entered.identifier}-${this.elements}`
    };
  }

  /** Opens the project to charges. */
  async release() {
    await this.app.goto(this.plan);
    await this.ui.press("Release", { saves: true });
  }

  /** Makes a job on the task's page, charged to the task. */
  async addJob(task: { name: string }, input: JobInput) {
    const { ui } = this;
    await this.openElement(task.name);
    await ui.press("Add Job");
    const entered = await ui.save(newJob, {
      itemId: input.part.readableId,
      quantity: input.quantity,
      deadlineType: "Soft Deadline",
      dueDate: laterDate()
    });
    const id = await ui.recordId("job");
    return bindRecord(
      Job,
      { id, readableId: await ui.title(), entered },
      this.context
    );
  }

  readonly assert = {
    /** The task's page lists `job`, and the plan's tree shows how much
     *  of it is made: "0 of 1". */
    taskHasJob: async (
      task: { name: string },
      { readableId }: { readableId: string },
      made: string
    ) => {
      await this.openElement(task.name);
      await this.ui.sees(readableId);
      await this.app.goto(`/x/project/${this.made.id}/elements?layout=tree`);
      await this.ui.sees(`${readableId} · ${made}`);
    },
    /** The task's estimate has a line that `job` supplies. */
    taskEstimateHasJob: async (
      task: { name: string },
      { readableId }: { readableId: string }
    ) => {
      await this.openElement(task.name);
      await this.ui.press("Estimated");
      await this.ui.in("tabpanel").sees(readableId);
    },
    /** The plan's list shows each text: a code, a name, a message. */
    planShows: async (...texts: string[]) => {
      await this.app.goto(this.plan);
      await this.ui.sees(...texts);
    },
    /** The element's own page holds `code` pinned, or none pinned. */
    hasPinnedCode: async (element: string, code: string | null) => {
      await this.openElement(element);
      await expect(
        this.ui.named(code ? `Edit WBS code: ${code}` : "Add WBS code")
      ).toBeVisible();
    }
  };
}

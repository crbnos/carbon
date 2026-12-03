// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  any,
  bindRecord,
  defineRecord,
  expect,
  faker,
  form,
  type TestFormInput,
  unique
} from "@carbon/testing/helpers";
import type { projectValidator } from "~/modules/projects/projects.models";
import { laterDate } from "../made-up.ts";
import { job, type JobInput, newJob } from "../production/job.ts";

const details = form<TestFormInput<typeof projectValidator>>("project");

/** A project, its plan a tree of elements numbered as a WBS. */
export const project = defineRecord({
  name: "project",

  /** `template` starts the plan from a MIL-STD-881F appendix, as the Copy
   *  from list names it ("MIL-STD-881F Appendix B"). A `customer`'s project
   *  is work for them: its cost waits in Project WIP until a contract bills it. */
  async create(
    { app, ui },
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
  },

  actions: (project, context) => {
    const { app, ui } = context;
    const plan = `/x/project/${project.id}/elements?layout=list`;
    /** Opens the element named so from the plan. */
    const openElement = async (name: string) => {
      await app.goto(plan);
      await ui.press(name);
    };
    const openWbsMenu = async () => {
      await app.goto(plan);
      await ui.press("WBS options");
    };
    // The plan numbers its elements in the order they are made.
    let elements = 0;
    return {
      /** Types `code` as the element's WBS code, which pins it. */
      async setWbsCode(element: string, code: string) {
        await openElement(element);
        await ui.named(/^(Edit|Add) WBS code/).click();
        await ui.type("WBS code", code);
      },

      /** Unpins the codes of the element and everything under it. */
      async renumber(element: string) {
        await openElement(element);
        await ui.press("More options");
        await ui.press("Renumber WBS", { saves: true });
      },

      /** Pins every code the plan derives. */
      async pinWbsCodes() {
        await openWbsMenu();
        await ui.press("Pin WBS codes");
        await ui.press("Pin", { saves: true });
      },

      async exportCsv() {
        await openWbsMenu();
        return ui.download("Export CSV");
      },

      async exportMsProject() {
        await openWbsMenu();
        return ui.download("Export MS Project XML");
      },

      /** Picks `csv` in Import CSV; the preview is then on the page. */
      async previewImport(csv: string) {
        await openWbsMenu();
        await ui.press("Import CSV");
        await ui.upload("CSV file", {
          name: "wbs.csv",
          mimeType: "text/csv",
          text: csv
        });
      },

      /** Applies the import the preview shows. */
      async applyImport() {
        await ui.press("Apply", { saves: true });
      },

      /** Adds a task at the top of the plan, which takes charges. */
      async addTask() {
        await app.goto(plan);
        await ui.press("New Element");
        await ui.press("Task");
        const name = unique(faker.hacker.ingverb());
        await ui.type("Title", name);
        await ui.press("Create element", { saves: true });
        elements += 1;
        return {
          name,
          /** As the task pickers list it. */
          readableId: `${project.entered.identifier}-${elements}`
        };
      },

      /** Opens the project to charges. */
      async release() {
        await app.goto(plan);
        await ui.press("Release", { saves: true });
      },

      /** Makes a job on the task's page, charged to the task. */
      async addJob(task: { name: string }, input: JobInput) {
        await openElement(task.name);
        await ui.press("Add Job");
        const entered = await ui.save(newJob, {
          itemId: input.part.readableId,
          quantity: input.quantity,
          deadlineType: "Soft Deadline",
          dueDate: laterDate()
        });
        const id = await ui.recordId("job");
        return bindRecord(
          job,
          { id, readableId: await ui.title(), entered },
          context
        );
      },

      assert: {
        /** The task's page lists `job`, and the plan's tree shows how much
         *  of it is made: "0 of 1". */
        async taskHasJob(
          task: { name: string },
          { readableId }: { readableId: string },
          made: string
        ) {
          await openElement(task.name);
          await ui.sees(readableId);
          await app.goto(`/x/project/${project.id}/elements?layout=tree`);
          await ui.sees(`${readableId} · ${made}`);
        },
        /** The task's estimate has a line that `job` supplies. */
        async taskEstimateHasJob(
          task: { name: string },
          { readableId }: { readableId: string }
        ) {
          await openElement(task.name);
          await ui.press("Estimated");
          await ui.in("tabpanel").sees(readableId);
        },
        /** The plan's list shows each text: a code, a name, a message. */
        async planShows(...texts: string[]) {
          await app.goto(plan);
          await ui.sees(...texts);
        },
        /** The element's own page holds `code` pinned, or none pinned. */
        async hasPinnedCode(element: string, code: string | null) {
          await openElement(element);
          await expect(
            ui.named(code ? `Edit WBS code: ${code}` : "Add WBS code")
          ).toBeVisible();
        }
      }
    };
  }
});

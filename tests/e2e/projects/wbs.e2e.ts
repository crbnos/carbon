// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { faker, unique } from "@carbon/testing/helpers";
import { expect, test } from "../test.ts";

const APPENDIX_B = "MIL-STD-881F Appendix B";

/** The lines of a CSV, each split at its commas: right for a row whose
 *  cells hold none, as the rows read here do. */
const rowsOf = (csv: string) =>
  csv
    .trim()
    .split(/\r?\n/)
    .map((line) => line.split(","));

/** The `<Task>` of an MS Project XML file whose name is `name`. */
const taskNamed = (xml: string, name: string) =>
  xml.split("<Task>").find((task) => task.includes(`<Name>${name}</Name>`)) ??
  "";

test.describe("WBS", () => {
  test("a project from an 881F template has its WBS pinned and exports it as CSV and MS Project XML", async ({
    carbon
  }) => {
    const project = await carbon.project.create({ template: APPENDIX_B });

    // Appendix B's level 1, a level 2 and a level 3 element, with their codes.
    await project.assert.planShows(
      "1.0",
      "Electronics/Avionics/Generic Systems",
      "1.4",
      "Program Management",
      "1.4.5",
      "Other Program Management 1...n (Specify)",
      "1.13"
    );
    await project.assert.hasPinnedCode("Program Management", "1.4");

    // The CSV is what another tool reads: its file name, its columns, one
    // row per element of the 52, and each row's code under its parent's.
    const csv = await project.exportCsv();
    expect(csv.name).toBe(`${project.entered.identifier}-wbs.csv`);
    const [header, ...rows] = rowsOf(csv.text);
    expect(header).toEqual([
      "Element ID",
      "WBS Code",
      "Parent WBS Code",
      "Level",
      "Type",
      "Name",
      "Start",
      "Target",
      "Budget",
      "Predecessors"
    ]);
    expect(rows).toHaveLength(52);
    const programManagement = rows.find((row) => row[1] === "1.4");
    expect(programManagement?.slice(1, 4)).toEqual(["1.4", "1.0", "2"]);
    expect(programManagement?.[5]).toBe("Program Management");

    // MS Project rebuilds its outline from the numbers: the root is 1, its
    // fourth child 1.4, a summary over its own five.
    const xml = await project.exportMsProject();
    expect(xml.name).toBe(`${project.entered.identifier}.xml`);
    expect(xml.text.split("<Task>")).toHaveLength(53);
    const task = taskNamed(xml.text, "Program Management");
    for (const tag of [
      "<WBS>1.4</WBS>",
      "<OutlineNumber>1.4</OutlineNumber>",
      "<OutlineLevel>2</OutlineLevel>",
      "<Summary>1</Summary>"
    ])
      expect(task).toContain(tag);
  });

  test("a WBS CSV import is previewed, refused while a row has an error, and applied when every row is good", async ({
    carbon,
    ui
  }) => {
    const project = await carbon.project.create({ template: APPENDIX_B });
    const header = "Element ID,WBS Code,Parent WBS Code,Type,Name";

    // 1.1 is Prime Mission Product's already.
    await project.previewImport(`${header}\n,1.1,1.0,Task,Duplicate\n`);
    await ui.sees("Error", "Fix 1 errors to apply");
    await expect(ui.named("Fix 1 errors to apply")).toBeDisabled();
    await ui.press("Cancel");

    const name = unique(faker.commerce.productName());
    await project.previewImport(`${header}\n,1.4.6,1.4,Task,${name}\n`);
    await ui.sees("Create", "1.4.6", name);
    await project.applyImport();

    await project.assert.planShows("1.4.6", name);
    await project.assert.hasPinnedCode(name, "1.4.6");
  });

  test("a typed WBS code is pinned unless another element holds it, and Renumber unpins a branch until the codes are pinned again", async ({
    carbon,
    ui
  }) => {
    const project = await carbon.project.create({ template: APPENDIX_B });

    await project.setWbsCode("Program Management", "1.1");
    await ui.sees("WBS code 1.1 is already pinned in this project");
    await project.assert.hasPinnedCode("Program Management", "1.4");

    await project.setWbsCode("Program Management", "1.40");
    await project.assert.hasPinnedCode("Program Management", "1.40");
    await project.assert.planShows("1.40");

    // Program Management and its five children.
    await project.renumber("Program Management");
    await ui.sees("6 WBS codes unpinned");
    await project.assert.hasPinnedCode("Program Management", null);
    await project.assert.planShows("1.4");

    await project.pinWbsCodes();
    await ui.sees("6 WBS codes pinned");
    await project.assert.hasPinnedCode("Program Management", "1.4");
  });
});

// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { unusedTestId } from "./unused-test-id";

describe("unusedTestId", () => {
  const find = (app: string, tests: string) =>
    unusedTestId
      .find({
        registry: { action: ["job.release"], form: ["part"] },
        app: [{ file: "JobHeader.tsx", contents: app }],
        tests: [{ file: "job.ts", contents: tests }]
      })
      .map(({ snippet, message }) => `${snippet} ${message.split(".")[0]}`);

  const app = `<Button data-testid={getTestId("action", "job.release")} />
    <ValidatedForm data-testid={getTestId("form", "part")} />`;
  const tests = `form<TestFormInput<typeof partValidator>>(\n  "part"\n);
    ui.action("job.release").tap();`;

  it("accepts a name an element has and a test uses", () => {
    expect(find(app, tests)).toEqual([]);
  });

  it("unused-test-id flags a name no test uses", () => {
    expect(find(app, `form<PartInput>("part")`)).toEqual([
      'action: "job.release" No browser test uses it'
    ]);
  });

  it("flags a name no element has, though another kind has that name", () => {
    expect(find(app.replace(`"action"`, `"dialog"`), tests)).toEqual([
      'action: "job.release" No element of the app has it'
    ]);
  });
});

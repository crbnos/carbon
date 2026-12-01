// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { noLiteralTestId } from "./no-literal-test-id";

describe("noLiteralTestId", () => {
  const scan = (contents: string) =>
    noLiteralTestId.scan("apps/erp/app/modules/sales/ui/Thing.tsx", contents);

  it("no-literal-test-id flags an id typed as a string, at its line", () => {
    const violations = scan(
      `<Button\n  data-testid="action:quote.send"\n  onClick={send}\n/>`
    );
    expect(violations).toHaveLength(1);
    expect(violations[0]!.line).toBe(2);
  });

  it("no-literal-test-id flags a string wrapped in braces or a template", () => {
    expect(scan(`<div data-testid={"dialog:quote.send"} />`)).toHaveLength(1);
    expect(scan("<div data-testid={`dialog:quote.send`} />")).toHaveLength(1);
  });

  it("no-literal-test-id flags an id built somewhere else", () => {
    expect(scan("<Checkbox data-testid={id} />")).toHaveLength(1);
  });

  it("accepts an id from the list, a field id and a passed-through prop", () => {
    expect(
      scan(
        `<Button data-testid={getTestId("action", "quote.send")} />\n<FormControl data-testid={getTestId("field", name)} />\n<Button data-testid={testId} />`
      )
    ).toEqual([]);
  });
});

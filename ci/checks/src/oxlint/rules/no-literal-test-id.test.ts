// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { findings, snippets } from "../findings";
import { noLiteralTestId } from "./no-literal-test-id";

describe("no-literal-test-id", () => {
  it("flags an id typed as a string, at its line", () => {
    expect(
      findings(
        noLiteralTestId,
        `const send = (
  <Button
    data-testid="action:quote.send"
    onClick={send}
  />
);`
      ).map(({ line, snippet }) => [line, snippet])
    ).toEqual([[3, 'data-testid="action:quote.send"']]);
  });

  it.each([
    'data-testid={"dialog:quote.send"}',
    "data-testid={`dialog:quote.send`}",
    "data-testid={id}"
  ])("flags %s", (attribute) => {
    expect(
      snippets(noLiteralTestId, `const x = <div ${attribute} />;`)
    ).toEqual([attribute]);
  });

  it("accepts an id from the list and one passed to a shared component", () => {
    expect(
      snippets(
        noLiteralTestId,
        `const ids = [
  <Button data-testid={getTestId("action", "quote.send")} />,
  <FormControl data-testid={getTestId("field", name)} />,
  <Button data-testid={testId} />
];`
      )
    ).toEqual([]);
  });
});

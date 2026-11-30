// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { TestRegistry } from "./registry.ts";

describe("TestRegistry", () => {
  const ids: string[] = Object.values(TestRegistry);

  it("gives every element its own id", () => {
    const repeated = ids.filter((id, index) => ids.indexOf(id) !== index);
    expect(repeated).toEqual([]);
  });

  it("writes every id as action:, dialog: or form:, then kebab-case words", () => {
    const wellFormed =
      /^(action|dialog|form):[a-z]+(-[a-z]+)*(\.[a-z]+(-[a-z]+)*)?$/;
    expect(ids.filter((id) => !wellFormed.test(id))).toEqual([]);
  });

  it("keys every id by its record and name: <record>.<name>", () => {
    const keyFormed = /^(submit|[a-z][a-zA-Z]*\.[a-z][a-zA-Z]*)$/;
    expect(
      Object.keys(TestRegistry).filter((key) => !keyFormed.test(key))
    ).toEqual([]);
  });
});

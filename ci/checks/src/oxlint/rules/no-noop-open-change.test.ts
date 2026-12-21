// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { findings, snippets } from "../findings";
import { noNoopOpenChange } from "./no-noop-open-change";

describe("no-noop-open-change", () => {
  it("flags a handler that does nothing", () => {
    expect(
      findings(
        noNoopOpenChange,
        `const dialogs = [
  <Modal open onOpenChange={() => {}} />,
  <Drawer
    open
    onOpenChange={() => {
      /* intentionally non-dismissable */
    }}
  />,
  <Modal open onOpenChange={() => undefined} />,
  <Modal open onOpenChange={noop} />
];`
      ).map(({ line }) => line)
    ).toEqual([2, 5, 9, 10]);
  });

  it("accepts a real handler and no handler", () => {
    expect(
      snippets(
        noNoopOpenChange,
        `const dialogs = [
  <Modal open />,
  <Modal open onOpenChange={(open) => { if (!open) onClose(); }} />,
  <Modal open onOpenChange={() => onClose()} />,
  <Drawer open onOpenChange={setOpen} />
];`
      )
    ).toEqual([]);
  });
});

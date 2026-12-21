// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import {
  type OperationLabelInput,
  shouldPrintOperationLabel
} from "./travelers.ts";

function base(
  overrides: Partial<OperationLabelInput> = {}
): OperationLabelInput {
  return {
    isFirstOperation: false,
    isLastOperation: false,
    isTopLevelMakeMethod: true,
    travelerLabels: false,
    travelerPrinted: false,
    printLabelOnCompletion: false,
    ...overrides
  };
}

describe("shouldPrintOperationLabel", () => {
  it("prints at the first operation when travelers are off, even if one printed before", () => {
    expect(
      shouldPrintOperationLabel(
        base({ isFirstOperation: true, travelerPrinted: true })
      )
    ).toBe(true);
  });

  it("skips the last sub-assembly operation even with the completion flag", () => {
    expect(
      shouldPrintOperationLabel(
        base({
          isLastOperation: true,
          isTopLevelMakeMethod: false,
          printLabelOnCompletion: true
        })
      )
    ).toBe(false);
  });

  it("prints on a single-operation routing with both settings on", () => {
    expect(
      shouldPrintOperationLabel(
        base({
          isFirstOperation: true,
          isLastOperation: true,
          travelerLabels: true,
          travelerPrinted: true,
          printLabelOnCompletion: true
        })
      )
    ).toBe(true);
  });
});

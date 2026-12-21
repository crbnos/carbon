// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  BLOCK_META,
  DOCUMENT_DEFINITIONS,
  DOCUMENT_TEMPLATE_TYPES
} from "@carbon/documents/template";
import { describe, expect, it } from "vitest";
import {
  BLOCK_NAMES,
  DOCUMENT_GROUP_NAMES,
  DOCUMENT_NAMES
} from "./documentNames";

describe("document names", () => {
  it("names every block as BLOCK_META labels it", () => {
    for (const [type, meta] of Object.entries(BLOCK_META)) {
      expect(BLOCK_NAMES[type as keyof typeof BLOCK_NAMES], type).toMatchObject(
        { message: meta.label }
      );
    }
  });

  it("names every document and group as its definition does", () => {
    for (const type of DOCUMENT_TEMPLATE_TYPES) {
      const { label, group } = DOCUMENT_DEFINITIONS[type];
      expect(DOCUMENT_NAMES[type], type).toMatchObject({ message: label });
      expect(DOCUMENT_GROUP_NAMES[group], type).toMatchObject({
        message: group
      });
    }
  });
});

// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { DataType } from "~/modules/shared/types";
import { customFieldValues } from "~/utils/form";
import { visibleCustomInputs } from "./customFieldInputs";

describe("custom fields on an edit form", () => {
  it("never validates a required file or a field hidden by its tags", () => {
    const text = {
      dataTypeId: DataType.Text,
      sortOrder: 2,
      tags: null,
      required: true
    };
    const tagged = { ...text, sortOrder: 1, tags: ["A"] };
    const file = { ...text, dataTypeId: DataType.File };
    expect(visibleCustomInputs([text, tagged, file], [])).toEqual([text]);
    expect(visibleCustomInputs([text, tagged, file], ["A"])).toEqual([
      tagged,
      text
    ]);
  });

  // The comparison must match what each control actually posts.
  it("keeps the last switch entry, the explicit off value, dates and numeric zero", () => {
    const form = new FormData();
    form.append("name", "Bracket");
    form.append("original-custom-ready", "");
    form.append("custom-ready", "");
    form.append("custom-ready", "on");
    form.append("custom-released", "");
    form.append("custom-date", "2026-12-12");
    form.append("custom-weight", "0");
    expect(customFieldValues(form)).toEqual({
      "custom-ready": "on",
      "custom-released": "",
      "custom-date": "2026-12-12",
      "custom-weight": "0"
    });
  });
});

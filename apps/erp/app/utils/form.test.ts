// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { setCustomFields } from "./form";

describe("setCustomFields", () => {
  it("omits untouched values on an edit and keeps defaults on a create", () => {
    const form = new FormData();
    form.set("name", "Bracket");
    form.set("original-custom-grade", "A");
    form.set("custom-grade", "A");
    form.set("original-custom-length", "0");
    form.set("custom-length", "0");
    form.set("original-custom-due", "2026-12-21");
    form.set("custom-due", "");
    form.set("original-custom-ready", "on");
    form.append("custom-ready", "");
    form.append("custom-ready", "on");
    form.set("original-custom-released", "on");
    form.set("custom-released", "");
    expect(setCustomFields(form)).toEqual({ due: "", released: "" });
    expect(setCustomFields(form, { isCreate: true })).toEqual({
      grade: "A",
      length: "0",
      due: "",
      ready: "on",
      released: ""
    });
  });

  it("keeps literal keys in plain submissions and ignores blank IDs and files", () => {
    const form = new FormData();
    form.set("custom-", "malformed");
    form.set("custom-  ", "malformed");
    form.set("custom-file", new Blob(["content"]));
    form.set("custom-__proto__", "value");
    form.set("custom-$carbon:customFields", "patch-v1");
    const fields = setCustomFields(form);
    expect(Object.entries(fields)).toEqual([
      ["__proto__", "value"],
      ["$carbon:customFields", "patch-v1"]
    ]);
    expect(Object.getPrototypeOf(fields)).toBe(Object.prototype);
  });
});

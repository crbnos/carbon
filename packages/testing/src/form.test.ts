// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, expectTypeOf, it } from "vitest";
import { z } from "zod";
import { zfd } from "zod-form-data";
import { form, type TestFormInput } from "./form.ts";
import type { Ui } from "./ui.ts";

const part = z.object({
  name: z.string(),
  replenishmentSystem: z.enum(["Buy", "Make"]),
  unitCost: zfd.numeric(z.number().optional()),
  notes: zfd.text(z.string().nullable().optional()),
  active: zfd.checkbox(),
  tags: zfd.repeatable(z.array(z.string())),
  steps: zfd.json(z.array(z.object({ id: z.string() }))),
  drawing: zfd.file(z.instanceof(File).optional())
});

type Part = {
  name?: string;
  replenishmentSystem?: "Buy" | "Make";
  unitCost?: number;
  notes?: string;
  active?: boolean;
};

describe("TestFormInput", () => {
  it("takes what the validator makes of each field a test can fill", () => {
    expectTypeOf<TestFormInput<typeof part>>().toEqualTypeOf<Part>();
  });

  it("sees through refinements, intersections and form data", () => {
    const refined = part.refine(() => true);
    const both = part.and(z.object({ revision: z.string() }));
    const posted = zfd.formData({ quantity: zfd.numeric(z.number()) });
    expectTypeOf<TestFormInput<typeof refined>>().toEqualTypeOf<Part>();
    expectTypeOf<TestFormInput<typeof both>>().toEqualTypeOf<{
      [Key in keyof (Part & { revision?: string })]?: (Part & {
        revision?: string;
      })[Key];
    }>();
    expectTypeOf<TestFormInput<typeof posted>>().toEqualTypeOf<{
      quantity?: number;
    }>();
  });

  it("has the fields of every branch of a union", () => {
    const line = z.discriminatedUnion("type", [
      z.object({ type: z.literal("Part"), itemId: z.string() }),
      z.object({ type: z.literal("Comment"), text: z.string() })
    ]);
    expectTypeOf<TestFormInput<typeof line>>().toEqualTypeOf<{
      type?: "Part" | "Comment";
      itemId?: string;
      text?: string;
    }>();
  });

  it("leaves out what a page posts in a hidden field", () => {
    const order = z.object({
      reference: z.string(),
      lines: z.string().transform((json): { id: string }[] => JSON.parse(json))
    });
    expectTypeOf<TestFormInput<typeof order>>().toEqualTypeOf<{
      reference?: string;
    }>();
  });
});

describe("form", () => {
  it("is found in the dialog it names, and a page's only form in the page", () => {
    expect(form<Part>("job.completeDialog").within).toBe("job.completeDialog");
    expect(form<Part>().within).toBeUndefined();
  });
});

/** Never run: what must not compile. The typecheck fails a line that does. */
export async function refused(ui: Ui) {
  const newPart = form<TestFormInput<typeof part>>();
  await ui.save(newPart, { name: "Bracket", replenishmentSystem: "Make" });
  // @ts-expect-error a field the form does not have
  await ui.save(newPart, { nmae: "Bracket" });
  // @ts-expect-error a value the field does not take
  await ui.save(newPart, { replenishmentSystem: "Byu" });
  // @ts-expect-error a number given as text
  await ui.save(newPart, { unitCost: "4" });
  // @ts-expect-error a list, which no field is filled with
  await ui.save(newPart, { tags: ["a"] });
  // @ts-expect-error a dialog is not an action
  ui.action("job.completeDialog");
  // @ts-expect-error an action holds nothing
  ui.within("job.complete");
  // @ts-expect-error a form is found in a dialog or a form
  form<Part>("job.complete");
}

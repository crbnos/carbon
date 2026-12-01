// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, expectTypeOf, it } from "vitest";
import { z } from "zod";
import { type FormValues, form } from "./form.ts";
import type { Ui } from "./ui.ts";

const partValidator = z.object({
  name: z.string(),
  replenishmentSystem: z.enum(["Buy", "Make"]),
  unitCost: z.number().optional(),
  active: z.boolean(),
  tags: z.array(z.string())
});

describe("form", () => {
  const part = form<typeof partValidator>("job.completeDialog");

  it("is found in the dialog it names, and a page's only form in the page", () => {
    expect(part.within).toBe("job.completeDialog");
    expect(form<typeof partValidator>().within).toBeUndefined();
  });

  it("takes what the validator does, of the fields a test can fill", () => {
    expectTypeOf<FormValues<typeof part>>().toEqualTypeOf<{
      name?: string;
      replenishmentSystem?: "Buy" | "Make";
      unitCost?: number;
      active?: boolean;
    }>();
  });
});

/** Never run: what must not compile. The typecheck fails a line that does. */
export async function refused(ui: Ui) {
  const part = form<typeof partValidator>();
  await ui.save(part, { name: "Bracket", replenishmentSystem: "Make" });
  // @ts-expect-error a field the form does not have
  await ui.save(part, { nmae: "Bracket" });
  // @ts-expect-error a value the field does not take
  await ui.save(part, { replenishmentSystem: "Byu" });
  // @ts-expect-error a number given as text
  await ui.save(part, { unitCost: "4" });
  // @ts-expect-error a dialog is not an action
  ui.action("job.completeDialog");
  // @ts-expect-error an action holds nothing
  ui.within("job.complete");
  // @ts-expect-error a form is found in a dialog or a form
  form<typeof partValidator>("job.complete");
}

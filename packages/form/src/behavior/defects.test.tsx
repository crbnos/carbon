// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// @vitest-environment jsdom
import { act, cleanup, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import {
  Array as ArrayField,
  Combobox,
  Input,
  InputOTP,
  Select,
  SelectControlled,
  Submit
} from "../components";
import { ValidatedForm } from "../ValidatedForm";
import { answerLater, renderForm } from "./renderForm";

// Each test states the correct behavior for a defect of the old engine. The
// old engine failed every one; the RVF engine passes them.

afterEach(cleanup);

const options = [
  { value: "a", label: "Alpha" },
  { value: "b", label: "Beta" }
];
const anything = z.object({}).passthrough();

/** What the form would post right now, as name → values. */
function posted() {
  const form = document.querySelector("form");
  if (!form) throw new Error("no form");
  const entries: Record<string, string[]> = {};
  for (const [name, value] of new FormData(form)) {
    entries[name] = [...(entries[name] ?? []), String(value)];
  }
  return entries;
}

describe("defects of the old engine", () => {
  // Real case: apps/erp/app/modules/items/ui/ChangeNotice/AffectedItemForm.tsx
  it("1: twin forms without a key each keep their own defaults", async () => {
    function Twins() {
      const [mode, setMode] = useState<"unit" | "note">("unit");
      return (
        <>
          <button
            type="button"
            onClick={() => setMode(mode === "unit" ? "note" : "unit")}
          >
            Switch
          </button>
          {mode === "unit" ? (
            <ValidatedForm
              validator={anything}
              method="post"
              defaultValues={{ unit: "b" }}
            >
              <SelectControlled name="unit" label="Unit" options={options} />
            </ValidatedForm>
          ) : (
            <ValidatedForm
              validator={anything}
              method="post"
              defaultValues={{ note: "x" }}
            >
              <Input name="note" label="Note" />
            </ValidatedForm>
          )}
        </>
      );
    }
    renderForm(<Twins />);
    await vi.waitFor(() => expect(posted().unit).toEqual(["b"]));
    await userEvent.click(screen.getByRole("button", { name: "Switch" }));
    await screen.findByLabelText("Note");
    await userEvent.click(screen.getByRole("button", { name: "Switch" }));
    await vi.waitFor(() => expect(posted().unit).toEqual(["b"]));
  });

  // Real case: the InputOTP auto-submit on /mfa and /verify
  it("2: a complete code submits through the route action once", async () => {
    const action = vi.fn(answerLater(null));
    renderForm(
      <ValidatedForm validator={anything} method="post">
        <InputOTP name="code" label="Code" />
      </ValidatedForm>,
      { action }
    );
    await userEvent.type(await screen.findByLabelText("Code"), "123456");
    await vi.waitFor(() => expect(action).toHaveBeenCalledTimes(1));
  });

  // Real case: apps/erp/app/modules/invoicing/ui/Payment/PaymentForm.tsx
  it("3: a SelectControlled with only a value posts that value", async () => {
    renderForm(
      <ValidatedForm validator={anything} method="post">
        <SelectControlled
          name="unit"
          label="Unit"
          options={options}
          value="b"
        />
      </ValidatedForm>
    );
    await vi.waitFor(() => expect(posted().unit).toEqual(["b"]));
    expect(screen.getAllByText("Beta").length).toBeGreaterThan(0);
  });

  // Real case: the quote-to-order confirm step
  it("4: a SelectControlled value that differs from the default is kept", async () => {
    renderForm(
      <ValidatedForm
        validator={anything}
        method="post"
        defaultValues={{ unit: "a" }}
      >
        <SelectControlled
          name="unit"
          label="Unit"
          options={options}
          value="b"
        />
      </ValidatedForm>
    );
    await vi.waitFor(() => expect(posted().unit).toEqual(["b"]));
    expect(screen.getAllByText("Beta").length).toBeGreaterThan(0);
  });

  // Real case: an RMA line
  it("5: an empty Combobox against no default leaves nothing unsaved", async () => {
    const { router } = renderForm(
      <ValidatedForm validator={anything} method="post" defaultValues={{}}>
        <Combobox name="unit" label="Unit" options={options} value="" />
        <Submit>Save</Submit>
      </ValidatedForm>
    );
    await screen.findByText("Unit");
    await act(async () => {
      await router.navigate("/elsewhere");
    });
    expect(await screen.findByText("Elsewhere")).toBeTruthy();
    expect(screen.queryByText("Unsaved changes")).toBeNull();
  });

  // Found while writing the presentation tests: the default store ignores
  // setValue before it registers, so the auto-selected option is not posted.
  it("auto-select: a Select with one option posts that option", async () => {
    renderForm(
      <ValidatedForm validator={anything} method="post">
        <Select
          name="unit"
          label="Unit"
          options={[{ value: "only", label: "Only" }]}
          autoSelectSingleOption
        />
      </ValidatedForm>
    );
    await vi.waitFor(() => expect(posted().unit).toEqual(["only"]));
  });

  // Found in the browser pass: the list keyed its rows by index, so removing
  // the first row kept the first row's input and its typed text.
  it("Array: removing the first entry keeps what was typed in the second", async () => {
    renderForm(
      <ValidatedForm validator={anything} method="post">
        <ArrayField name="sizes" label="Sizes" />
      </ValidatedForm>
    );
    await userEvent.click(
      await screen.findByRole("button", { name: /Add option/ })
    );
    await userEvent.click(
      screen.getByRole("button", { name: /Add another option/ })
    );
    await userEvent.type(screen.getByLabelText("Sizes 1"), "1/2 in");
    await userEvent.type(screen.getByLabelText("Sizes 2"), "3/4 in");
    await userEvent.click(
      screen.getByRole("button", { name: "Remove Sizes 1" })
    );
    expect(posted()).toEqual({ "sizes[0]": ["3/4 in"] });
  });
});

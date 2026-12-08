// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// @vitest-environment jsdom
import { cleanup, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { zfd } from "zod-form-data";
import {
  Boolean,
  Combobox,
  Input,
  Number,
  Select,
  Submit
} from "../components";
import { InlineLabelsProvider } from "../internal/inlineField";
import { ValidatedForm } from "../ValidatedForm";
import { renderForm } from "./renderForm";

afterEach(cleanup);

const options = [
  { value: "a", label: "Alpha" },
  { value: "b", label: "Beta" }
];

const schema = z.object({
  name: z.string().min(1),
  notes: z.string().optional(),
  quantity: zfd.numeric(z.number().optional()),
  kind: z.string().optional(),
  pick: z.string().optional(),
  active: zfd.checkbox()
});

function AllFields(props: { isDisabled?: boolean; isReadOnly?: boolean }) {
  return (
    <ValidatedForm
      validator={schema}
      method="post"
      defaultValues={{ name: "x", active: false }}
      {...props}
    >
      <Input name="name" label="Name" />
      <Input name="notes" label="Notes" />
      <Number name="quantity" label="Quantity" />
      <Select name="kind" label="Kind" options={options} />
      <Combobox name="pick" label="Pick" options={options} />
      <Boolean name="active" label="Active" />
      <Submit>Save</Submit>
    </ValidatedForm>
  );
}

/** Whether each field's control is disabled or read-only, as a person can tell. */
function controlStates() {
  const states: Record<string, { disabled: boolean; readOnly: boolean }> = {};
  for (const name of ["name", "quantity", "kind", "pick", "active"]) {
    const group = screen.getByTestId(`field:${name}`);
    const control = group.querySelector<HTMLElement>(
      "input:not([type=hidden]), button, [role=switch], [role=combobox]"
    );
    if (!control) throw new Error(`field ${name} has no control`);
    states[name] = {
      disabled:
        control.hasAttribute("disabled") ||
        control.getAttribute("aria-disabled") === "true",
      readOnly:
        control.hasAttribute("readonly") ||
        control.getAttribute("aria-readonly") === "true"
    };
  }
  return states;
}

describe("how fields present themselves", () => {
  it("marks an optional field, and not a required one", async () => {
    renderForm(<AllFields />);
    const notes = await screen.findByTestId("field:notes");
    expect(notes.querySelector("[data-optional-tag]")?.textContent).toBe(
      "Optional"
    );
    expect(
      screen.getByTestId("field:name").querySelector("[data-optional-tag]")
    ).toBeNull();
  });

  it("disables every field of a disabled form", async () => {
    renderForm(<AllFields isDisabled />);
    await screen.findByTestId("field:name");
    expect(controlStates()).toMatchSnapshot();
  });

  it("makes every field of a read-only form read-only", async () => {
    renderForm(<AllFields isReadOnly />);
    await screen.findByTestId("field:name");
    expect(controlStates()).toMatchSnapshot();
  });

  it("submits the focused form with the save shortcut", async () => {
    const action = vi.fn(() => null);
    renderForm(<AllFields />, { action });
    await userEvent.click(await screen.findByLabelText("Name"));
    await userEvent.keyboard("{Meta>}{Enter}{/Meta}");
    await vi.waitFor(() => expect(action).toHaveBeenCalledTimes(1));
  });

  it("renders a field with inline labels as today", async () => {
    renderForm(
      <InlineLabelsProvider value={true}>
        <ValidatedForm
          validator={z.object({ notes: z.string().optional() })}
          method="post"
          defaultValues={{}}
        >
          <Input name="notes" label="Notes" />
        </ValidatedForm>
      </InlineLabelsProvider>
    );
    // React's generated ids (":r28:") depend on render order, not on the field.
    const html = (await screen.findByTestId("field:notes")).innerHTML;
    expect(html.replace(/:r[0-9a-z]+:/g, ":id:")).toMatchSnapshot();
  });
});

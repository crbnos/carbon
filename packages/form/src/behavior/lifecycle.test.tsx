// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// @vitest-environment jsdom
import { act, cleanup, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import {
  Array as ArrayField,
  ArrayNumeric,
  Boolean,
  Combobox,
  CreatableCombobox,
  CreatableMultiSelect,
  DatePicker,
  DateTimePicker,
  Hidden,
  Input,
  InputControlled,
  InputOTP,
  MultiSelect,
  Number,
  NumberControlled,
  Password,
  PhoneInput,
  Radios,
  Select,
  SelectControlled,
  Submit,
  TextArea,
  TextAreaControlled,
  TimePicker
} from "../components";
import { FieldArray } from "../internal/state/fieldArray";
import { ValidatedForm } from "../ValidatedForm";
import { renderForm } from "./renderForm";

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

describe("submitting", () => {
  it("puts every field back to its default with resetAfterSubmit", async () => {
    renderForm(
      <ValidatedForm
        validator={z.object({ name: z.string() })}
        method="post"
        defaultValues={{ name: "Bracket" }}
        resetAfterSubmit
      >
        <Input name="name" label="Name" />
        <Submit>Save</Submit>
      </ValidatedForm>
    );
    const name = (await screen.findByLabelText("Name")) as HTMLInputElement;
    await userEvent.clear(name);
    await userEvent.type(name, "Plate");
    await userEvent.click(screen.getByRole("button", { name: /Save/ }));
    await vi.waitFor(() =>
      expect((screen.getByLabelText("Name") as HTMLInputElement).value).toBe(
        "Bracket"
      )
    );
  });

  it("runs onAfterSubmit once after a successful submit", async () => {
    const onAfterSubmit = vi.fn();
    renderForm(
      <ValidatedForm
        validator={z.object({ name: z.string() })}
        method="post"
        defaultValues={{ name: "Bracket" }}
        onAfterSubmit={onAfterSubmit}
      >
        <Input name="name" label="Name" />
        <Submit>Save</Submit>
      </ValidatedForm>
    );
    await userEvent.click(await screen.findByRole("button", { name: /Save/ }));
    await vi.waitFor(() => expect(onAfterSubmit).toHaveBeenCalledTimes(1));
  });
});

describe("field arrays", () => {
  it("keeps the second item's value when the first is removed", async () => {
    renderForm(
      <ValidatedForm
        validator={anything}
        method="post"
        defaultValues={{ items: [{ name: "One" }, { name: "Two" }] }}
      >
        <FieldArray name="items">
          {(items, { remove }) =>
            items.map((item, index) => (
              <div key={item.key}>
                <Input name={`items[${index}].name`} label={`Item ${index}`} />
                <button type="button" onClick={() => remove(index)}>
                  Remove {index}
                </button>
              </div>
            ))
          }
        </FieldArray>
      </ValidatedForm>
    );
    await userEvent.click(
      await screen.findByRole("button", { name: "Remove 0" })
    );
    expect((screen.getByLabelText("Item 0") as HTMLInputElement).value).toBe(
      "Two"
    );
  });
});

describe("default values", () => {
  const fields: [string, ReactElement][] = [
    ["Array", <ArrayField key="f" name="field" label="Field" />],
    ["Boolean", <Boolean key="f" name="field" label="Field" />],
    [
      "Combobox",
      <Combobox key="f" name="field" label="Field" options={options} />
    ],
    [
      "CreatableCombobox",
      <CreatableCombobox key="f" name="field" label="Field" options={options} />
    ],
    [
      "CreatableMultiSelect",
      <CreatableMultiSelect
        key="f"
        name="field"
        label="Field"
        options={options}
      />
    ],
    ["DatePicker", <DatePicker key="f" name="field" label="Field" />],
    ["DateTimePicker", <DateTimePicker key="f" name="field" label="Field" />],
    ["Hidden", <Hidden key="f" name="field" />],
    ["Input", <Input key="f" name="field" label="Field" />],
    [
      "InputControlled",
      <InputControlled key="f" name="field" label="Field" value="Bracket" />
    ],
    ["InputOTP", <InputOTP key="f" name="field" label="Field" />],
    [
      "MultiSelect",
      <MultiSelect key="f" name="field" label="Field" options={options} />
    ],
    ["Number", <Number key="f" name="field" label="Field" />],
    [
      "NumberControlled",
      <NumberControlled key="f" name="field" label="Field" value={4} />
    ],
    ["Password", <Password key="f" name="field" label="Field" />],
    ["PhoneInput", <PhoneInput key="f" name="field" label="Field" />],
    ["Radios", <Radios key="f" name="field" label="Field" options={options} />],
    ["Select", <Select key="f" name="field" label="Field" options={options} />],
    [
      "SelectControlled",
      <SelectControlled
        key="f"
        name="field"
        label="Field"
        options={options}
        value="b"
      />
    ],
    ["TextArea", <TextArea key="f" name="field" label="Field" />],
    [
      "TextAreaControlled",
      <TextAreaControlled key="f" name="field" label="Field" value="Bracket" />
    ],
    ["TimePicker", <TimePicker key="f" name="field" label="Field" />]
  ];
  const defaults: Record<string, unknown> = {
    Array: ["one", "two"],
    Boolean: true,
    Combobox: "b",
    CreatableCombobox: "b",
    CreatableMultiSelect: ["a", "b"],
    DatePicker: "2026-11-25",
    DateTimePicker: "2026-11-25T10:30:00Z",
    Hidden: "hidden-value",
    Input: "Bracket",
    InputControlled: "Bracket",
    InputOTP: "123456",
    MultiSelect: ["a", "b"],
    Number: 4,
    NumberControlled: 4,
    Password: "secret",
    PhoneInput: "+14155550100",
    Radios: "b",
    Select: "b",
    SelectControlled: "b",
    TextArea: "Bracket",
    TextAreaControlled: "Bracket",
    TimePicker: "10:30"
  };

  it.each(fields)(
    "%s posts its default right after the first render",
    async (component, element) => {
      renderForm(
        <ValidatedForm
          validator={anything}
          method="post"
          defaultValues={{ field: defaults[component] }}
        >
          {element}
        </ValidatedForm>
      );
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 50));
      });
      expect(posted()).toMatchSnapshot();
    }
  );

  it("ArrayNumeric shows each default item", async () => {
    renderForm(
      <ValidatedForm
        validator={anything}
        method="post"
        defaultValues={{ field: [1, 2] }}
      >
        <ArrayNumeric name="field" label="Field" />
      </ValidatedForm>
    );
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    const shown = [
      ...document.querySelectorAll<HTMLInputElement>("input:not([type=hidden])")
    ].map((input) => input.value);
    expect(shown.filter((value) => value !== "")).toEqual(["1", "2"]);
  });
});

describe("the unsaved-changes prompt", () => {
  function NameForm() {
    return (
      <ValidatedForm
        validator={z.object({ name: z.string() })}
        method="post"
        defaultValues={{ name: "Bracket" }}
      >
        <Input name="name" label="Name" />
        <Submit>Save</Submit>
      </ValidatedForm>
    );
  }

  it("asks before leaving after a change", async () => {
    const { router } = renderForm(<NameForm />);
    await userEvent.type(await screen.findByLabelText("Name"), "s");
    await act(async () => {
      await router.navigate("/elsewhere");
    });
    const prompt = await screen.findByRole("dialog", {
      name: "Unsaved changes"
    });
    expect(prompt.textContent).toContain(
      "Are you sure you want to leave this page?"
    );
    expect(router.state.location.pathname).toBe("/");
  });

  it("does not ask when nothing changed", async () => {
    const { router } = renderForm(<NameForm />);
    await screen.findByLabelText("Name");
    await act(async () => {
      await router.navigate("/elsewhere");
    });
    expect(router.state.location.pathname).toBe("/elsewhere");
    expect(screen.queryByText("Unsaved changes")).toBeNull();
  });
});

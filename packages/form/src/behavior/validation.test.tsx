// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// @vitest-environment jsdom
import { act, cleanup, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useFetcher } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { zfd } from "zod-form-data";
import { Input, Number, Submit } from "../components";
import { validationError } from "../server";
import { ValidatedForm } from "../ValidatedForm";
import { renderForm } from "./renderForm";

afterEach(cleanup);

const schema = z.object({
  name: z.string().min(1, { message: "Name is required" }),
  quantity: zfd.numeric(
    z
      .number({ error: "Quantity is required" })
      .min(1, { message: "At least 1" })
  )
});

function LineForm({ disableFocusOnError }: { disableFocusOnError?: boolean }) {
  return (
    <ValidatedForm
      validator={schema}
      method="post"
      defaultValues={{ name: "", quantity: undefined }}
      disableFocusOnError={disableFocusOnError}
    >
      <Input name="name" label="Name" />
      <Number name="quantity" label="Quantity" />
      <Submit>Save</Submit>
    </ValidatedForm>
  );
}

function FetcherLineForm() {
  const fetcher = useFetcher();
  return (
    <ValidatedForm
      validator={schema}
      method="post"
      fetcher={fetcher}
      defaultValues={{ name: "", quantity: undefined }}
    >
      <Input name="name" label="Name" />
      <Number name="quantity" label="Quantity" />
      <Submit>Save</Submit>
    </ValidatedForm>
  );
}

const field = (label: string) =>
  screen.getByLabelText(label) as HTMLInputElement;
const save = () =>
  userEvent.click(screen.getByRole("button", { name: /Save/ }));
// The field that announces this error as its description: the error is on it.
const fieldWithError = (label: string, error: string) =>
  screen.findByRole("textbox", { name: label, description: error });

describe("when errors show", () => {
  it("shows no error when the field only takes focus", async () => {
    renderForm(<LineForm />);
    await userEvent.click(await screen.findByLabelText("Name"));
    expect(screen.queryByText("Name is required")).toBeNull();
  });

  it("validates from the second keystroke on, before the field loses focus", async () => {
    // The first keystroke marks the field touched; each keystroke after it validates.
    renderForm(<LineForm />);
    await userEvent.type(await screen.findByLabelText("Name"), "a{Backspace}");
    expect(await fieldWithError("Name", "Name is required")).toBe(
      field("Name")
    );
    expect(document.activeElement).toBe(field("Name"));
  });

  it("shows the error when the field loses focus", async () => {
    renderForm(<LineForm />);
    await userEvent.click(await screen.findByLabelText("Name"));
    await userEvent.tab();
    expect(await fieldWithError("Name", "Name is required")).toBe(
      field("Name")
    );
  });

  it("updates the error on each keystroke once the field is touched", async () => {
    renderForm(<LineForm />);
    await userEvent.click(await screen.findByLabelText("Name"));
    await userEvent.tab();
    await screen.findByText("Name is required");
    await userEvent.type(field("Name"), "a");
    await vi.waitFor(() =>
      expect(screen.queryByText("Name is required")).toBeNull()
    );
  });

  it("shows every field's error after a submit", async () => {
    renderForm(<LineForm />);
    await screen.findByLabelText("Name");
    await save();
    expect(await fieldWithError("Name", "Name is required")).toBe(
      field("Name")
    );
    expect(await fieldWithError("Quantity", "Quantity is required")).toBe(
      field("Quantity")
    );
  });
});

describe("focus after a failed submit", () => {
  it("focuses the first invalid field", async () => {
    renderForm(<LineForm />);
    await screen.findByLabelText("Name");
    await save();
    await screen.findByText("Name is required");
    expect(document.activeElement).toBe(field("Name"));
  });

  it("moves no focus with disableFocusOnError", async () => {
    renderForm(<LineForm disableFocusOnError />);
    await screen.findByLabelText("Name");
    await save();
    await screen.findByText("Name is required");
    expect(document.activeElement).not.toBe(field("Name"));
  });
});

describe("errors from the route action", () => {
  const takenAction = async ({ request }: { request: Request }) => {
    const submitted = Object.fromEntries(await request.formData());
    return validationError({ fieldErrors: { name: "Taken" } }, submitted);
  };

  it("puts the action's error on its field and keeps the typed values", async () => {
    renderForm(<LineForm />, { action: takenAction });
    await userEvent.type(await screen.findByLabelText("Name"), "Bracket");
    await userEvent.type(field("Quantity"), "2");
    await save();
    expect(await fieldWithError("Name", "Taken")).toBe(field("Name"));
    expect(field("Name").value).toBe("Bracket");
  });

  it("does the same for a form on a fetcher", async () => {
    renderForm(<FetcherLineForm />, { action: takenAction });
    await userEvent.type(await screen.findByLabelText("Name"), "Bracket");
    await userEvent.type(field("Quantity"), "2");
    await act(async () => {
      await save();
    });
    expect(await fieldWithError("Name", "Taken")).toBe(field("Name"));
    expect(field("Name").value).toBe("Bracket");
  });
});

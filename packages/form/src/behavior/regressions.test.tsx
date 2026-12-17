// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// @vitest-environment jsdom
import { useAction } from "@carbon/query";
import { act, cleanup, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { type ActionFunction, useFetcher } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { Hidden, Input, Submit } from "../components";
import { useControlField } from "../hooks";
import { useAdditionalValidatorsContext } from "../internal/AdditionalValidators";
import { validationError } from "../server";
import { useFormContext } from "../userFacingFormContext";
import { ValidatedForm } from "../ValidatedForm";
import { answerLater, renderForm } from "./renderForm";

afterEach(cleanup);

const anything = z.object({}).passthrough();
const field = (label: string) =>
  screen.getByLabelText(label) as HTMLInputElement;
const save = () =>
  userEvent.click(screen.getByRole("button", { name: /Save/ }));
// The field that announces this error as its description: the error is on it.
const fieldWithError = (label: string, error: string) =>
  screen.findByRole("textbox", { name: label, description: error });
const settle = () =>
  act(() => new Promise<void>((resolve) => setTimeout(resolve, 150)));

describe("errors from an action that names no form", () => {
  const refused = answerLater(
    validationError({ fieldErrors: { name: "Locked" } }).data
  );

  it("shows them in a form with an id", async () => {
    renderForm(
      <ValidatedForm id="operation" validator={anything} method="post">
        <Input name="name" label="Name" />
        <Submit>Save</Submit>
      </ValidatedForm>,
      { action: refused }
    );
    await save();
    expect(await fieldWithError("Name", "Locked")).toBe(field("Name"));
  });

  it("shows them, and keeps what was typed, in a fetcher's form with an id", async () => {
    function Form() {
      const fetcher = useFetcher();
      return (
        <ValidatedForm
          id="operation"
          fetcher={fetcher}
          validator={anything}
          method="post"
          resetAfterSubmit
        >
          <Input name="name" label="Name" />
          <Submit>Save</Submit>
        </ValidatedForm>
      );
    }
    renderForm(<Form />, { action: refused });
    await userEvent.type(field("Name"), "Deburr");
    await save();
    expect(await fieldWithError("Name", "Locked")).toBe(field("Name"));
    expect(field("Name").value).toBe("Deburr");
  });

  it("shows another form's errors in that form only", async () => {
    renderForm(
      <>
        <ValidatedForm id="one" validator={anything} method="post">
          <Input name="name" label="First" />
        </ValidatedForm>
        <ValidatedForm id="two" validator={anything} method="post">
          <Input name="name" label="Second" />
          <Submit>Save</Submit>
        </ValidatedForm>
      </>,
      {
        action: answerLater({ fieldErrors: { name: "Locked" }, formId: "two" })
      }
    );
    await save();
    expect(await screen.findAllByText("Locked")).toHaveLength(1);
  });
});

describe("a save made before the page is interactive", () => {
  it.each([
    ["/parts/new", "/parts/new"],
    [undefined, "/"]
  ])("goes where the form's own post goes: action %s", (action, posted) => {
    renderForm(
      <ValidatedForm validator={anything} method="post" action={action}>
        <Submit>Save</Submit>
      </ValidatedForm>
    );
    expect(
      screen.getByRole("button").closest("form")?.getAttribute("action")
    ).toBe(posted);
  });
});

describe("a submit", () => {
  it("ends when the action answers at once", async () => {
    renderForm(
      <ValidatedForm validator={anything} method="post">
        <Input name="name" label="Name" />
        <Submit>Save</Submit>
      </ValidatedForm>,
      { action: () => null }
    );
    await save();
    await settle();
    expect(document.querySelector("form")?.ariaBusy ?? null).toBeNull();
    expect(
      screen.getByRole("button", { name: /Save/ }).hasAttribute("disabled")
    ).toBe(false);
  });

  const answers: ["onSuccess" | "onSettled", ActionFunction][] = [
    ["onSuccess", () => ({ success: true })],
    ["onSettled", () => null]
  ];
  it.each(answers)(
    "through useAction runs %s when the action answers at once",
    async (callback, action) => {
      const ran = vi.fn();
      function Form() {
        const fetcher = useAction({ [callback]: ran });
        return (
          <ValidatedForm validator={anything} method="post" fetcher={fetcher}>
            <Submit>Save</Submit>
          </ValidatedForm>
        );
      }
      renderForm(<Form />, { action });
      await save();
      await settle();
      expect(ran).toHaveBeenCalledOnce();
    }
  );

  it("is not made by Enter in a form with no submit button", async () => {
    const { router } = renderForm(
      <ValidatedForm validator={anything}>
        <Input name="reference" label="Reference" />
      </ValidatedForm>
    );
    await userEvent.type(field("Reference"), "PO-1{Enter}");
    await settle();
    expect(router.state.location.search).toBe("");
  });

  it("of a form in a portal does not submit the form around it", async () => {
    const outer = vi.fn((_data: unknown, event: { preventDefault(): void }) =>
      event.preventDefault()
    );
    renderForm(
      <ValidatedForm validator={anything} method="post" onSubmit={outer}>
        <Input name="outer" label="Outer" />
        {createPortal(
          <form>
            <button type="submit">Inner</button>
          </form>,
          document.body
        )}
      </ValidatedForm>
    );
    await userEvent.click(screen.getByRole("button", { name: "Inner" }));
    await settle();
    expect(outer).not.toHaveBeenCalled();
  });

  it("raises what onSubmit throws", async () => {
    const raised: unknown[] = [];
    const listen = (reason: unknown) => raised.push(reason);
    process.on("unhandledRejection", listen);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    renderForm(
      <ValidatedForm
        validator={anything}
        method="post"
        onSubmit={() => {
          throw new Error("upload failed");
        }}
      >
        <Input name="name" label="Name" />
        <Submit>Save</Submit>
      </ValidatedForm>
    );
    await save();
    await settle();
    process.off("unhandledRejection", listen);
    vi.restoreAllMocks();
    expect(raised).toEqual([new Error("upload failed")]);
  });

  it("is refused by an additional validator, with a field's validation still running", async () => {
    const posts = vi.fn();
    const slow = z.object({ name: z.string() }).refine(
      () =>
        new Promise((resolve) => {
          setTimeout(() => resolve(true), 60);
        })
    );
    function Required() {
      const context = useAdditionalValidatorsContext();
      useEffect(() => {
        context?.register("custom", () => ({ custom: "Required" }));
      }, [context]);
      return null;
    }
    renderForm(
      <ValidatedForm
        validator={slow}
        method="post"
        defaultValues={{ name: "x" }}
      >
        <Required />
        <Input name="name" label="Name" />
        <Submit>Save</Submit>
      </ValidatedForm>,
      {
        action: () => {
          posts();
          return null;
        }
      }
    );
    await userEvent.type(field("Name"), "y");
    await save();
    await settle();
    expect(posts).not.toHaveBeenCalled();
  });
});

describe("after a save", () => {
  it("does not ask about unsaved changes", async () => {
    const { router } = renderForm(
      <ValidatedForm validator={anything} method="post">
        <Input name="name" label="Name" />
        <Submit>Save</Submit>
      </ValidatedForm>,
      { action: answerLater({ success: true }) }
    );
    await userEvent.type(field("Name"), "Bracket");
    await save();
    await settle();
    await act(() => router.navigate("/elsewhere"));
    expect(router.state.location.pathname).toBe("/elsewhere");
  });

  it("with resetAfterSubmit, the emptied form shows no errors while it is filled again", async () => {
    renderForm(
      <ValidatedForm
        validator={z.object({
          first: z.string().min(1, "First is required"),
          second: z.string().min(1, "Second is required")
        })}
        method="post"
        resetAfterSubmit
        defaultValues={{ first: "", second: "" }}
      >
        <Input name="first" label="First" />
        <Input name="second" label="Second" />
        <Submit>Save</Submit>
      </ValidatedForm>
    );
    await userEvent.type(field("First"), "1");
    await userEvent.type(field("Second"), "2");
    await save();
    await settle();
    expect(field("First").value).toBe("");
    await userEvent.type(field("First"), "x");
    await settle();
    expect(screen.queryByText("Second is required")).toBeNull();
  });
});

describe("a reset", () => {
  it("restores the defaults as they are now", async () => {
    function Reset() {
      const { reset } = useFormContext();
      return (
        <button type="button" onClick={reset}>
          Reset
        </button>
      );
    }
    function Form() {
      const [order, setOrder] = useState(1);
      return (
        <>
          <button type="button" onClick={() => setOrder(2)}>
            Next
          </button>
          <ValidatedForm
            validator={anything}
            method="post"
            defaultValues={{ sortOrder: order }}
          >
            <Hidden name="sortOrder" />
            <Reset />
          </ValidatedForm>
        </>
      );
    }
    renderForm(<Form />);
    await userEvent.click(screen.getByText("Next"));
    await userEvent.click(screen.getByText("Reset"));
    const form = document.querySelector("form");
    expect(form && new FormData(form).get("sortOrder")).toBe("2");
  });
});

it("fieldErrors stays the same object while the errors do", async () => {
  const onErrors = vi.fn();
  function Watch() {
    const { fieldErrors } = useFormContext();
    const [count, setCount] = useState(0);
    useEffect(() => onErrors(fieldErrors), [fieldErrors]);
    return (
      <button type="button" onClick={() => setCount(count + 1)}>
        Render
      </button>
    );
  }
  renderForm(
    <ValidatedForm
      validator={z.object({ name: z.string().min(1, "Required") })}
      method="post"
      defaultValues={{ name: "" }}
    >
      <Watch />
      <Input name="name" label="Name" />
      <Submit>Save</Submit>
    </ValidatedForm>
  );
  await save();
  await settle();
  onErrors.mockClear();
  await userEvent.click(screen.getByText("Render"));
  await userEvent.click(screen.getByText("Render"));
  expect(onErrors).not.toHaveBeenCalled();
});

it("a controlled field's setter stays the same function while the form changes", async () => {
  // The work center form clears its shifts in an effect keyed on the setter.
  // A setter that changed with every write looped until React gave up.
  const onSetter = vi.fn();
  function ClearWhenInactive() {
    const [, setShifts] = useControlField<string[]>("shifts");
    useEffect(() => {
      onSetter();
      setShifts([]);
    }, [setShifts]);
    return null;
  }
  renderForm(
    <ValidatedForm validator={anything} method="post">
      <ClearWhenInactive />
      <Input name="name" label="Name" />
      <Submit>Save</Submit>
    </ValidatedForm>
  );
  await settle();
  onSetter.mockClear();
  await userEvent.type(field("Name"), "Mill");
  expect(onSetter).not.toHaveBeenCalled();
});

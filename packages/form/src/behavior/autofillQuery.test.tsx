// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// @vitest-environment jsdom
import { toast } from "@carbon/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { Combobox, InputControlled, NumberControlled } from "../components";
import { useAutofillQuery, usePick } from "../useAutofillQuery";
import { ValidatedForm } from "../ValidatedForm";
import { renderForm } from "./renderForm";

type Answer = { description: string; quantity: number };

/** One open lookup per item: the test answers it, or fails it, when it wants. */
let lookups: Map<
  string,
  { answer: (value: Answer) => void; fail: (error: Error) => void }
>;
let client: QueryClient;

const lookup = (itemId: string) =>
  new Promise<Answer>((resolve, reject) => {
    lookups.set(itemId, { answer: resolve, fail: reject });
  });

async function answer(itemId: string, value: Answer) {
  await vi.waitFor(() => expect(lookups.has(itemId)).toBe(true));
  await act(async () => lookups.get(itemId)!.answer(value));
}

const items = [
  { value: "a", label: "Alpha" },
  { value: "b", label: "Beta" }
];

function LineForm({
  opening,
  onFill,
  errorMessage,
  fallback
}: {
  opening?: string;
  onFill?: (answer: Answer) => void;
  errorMessage?: string;
  fallback?: Partial<Answer>;
}) {
  const [item, pickItem] = usePick(opening);
  const itemId = item.value;
  const [line, setLine] = useState({ description: "Saved", quantity: 7 });
  const autofill = useAutofillQuery({
    key: ["test-line", itemId, item.count],
    enabled: Boolean(itemId),
    query: () => lookup(itemId),
    errorMessage,
    values: line,
    fields: (answer: Answer) => ({
      description: answer.description,
      quantity: answer.quantity
    }),
    onFill: (patch, answer) => {
      setLine((current) => ({ ...current, ...patch }));
      onFill?.(answer);
    },
    fallback: fallback && {
      values: fallback,
      onFill: (patch) => setLine((current) => ({ ...current, ...patch }))
    }
  });
  return (
    <ValidatedForm
      validator={z.object({}).passthrough()}
      defaultValues={{ description: "Saved", quantity: 7 }}
      method="post"
    >
      <button type="button" onClick={() => pickItem("a")}>
        Pick Alpha
      </button>
      <button type="button" onClick={() => pickItem("b")}>
        Pick Beta
      </button>
      <Combobox
        name="itemId"
        label="Item"
        options={items}
        isLoading={autofill.isFetching}
      />
      <InputControlled
        name="description"
        label="Description"
        value={line.description}
        onChange={(description) =>
          setLine((current) => ({ ...current, description }))
        }
      />
      <NumberControlled
        name="quantity"
        label="Quantity"
        value={line.quantity}
        onChange={(quantity) =>
          setLine((current) => ({ ...current, quantity }))
        }
      />
    </ValidatedForm>
  );
}

function renderLine(props: Parameters<typeof LineForm>[0] = {}) {
  return renderForm(
    <QueryClientProvider client={client}>
      <LineForm {...props} />
    </QueryClientProvider>
  );
}

const description = () =>
  screen.getByLabelText<HTMLInputElement>("Description").value;

/** What the form would post for a field right now. */
const posted = (name: string) =>
  new FormData(document.querySelector("form")!).getAll(name).map(String);

const pick = (label: string) =>
  userEvent.click(screen.getByRole("button", { name: `Pick ${label}` }));

beforeEach(() => {
  lookups = new Map();
  client = new QueryClient();
});
afterEach(() => {
  cleanup();
  client.clear();
  vi.restoreAllMocks();
});

describe("useAutofillQuery", () => {
  it("keeps a value typed while the lookup runs", async () => {
    renderLine();
    await pick("Alpha");
    await userEvent.clear(screen.getByLabelText("Description"));
    await userEvent.type(screen.getByLabelText("Description"), "Typed");
    await answer("a", { description: "Alpha part", quantity: 5 });

    await vi.waitFor(() => expect(posted("quantity")).toEqual(["5"]));
    expect(description()).toBe("Typed");
  });

  it("fills a value typed before the pick with the answer", async () => {
    renderLine();
    await userEvent.clear(screen.getByLabelText("Description"));
    await userEvent.type(screen.getByLabelText("Description"), "Early");
    await pick("Alpha");
    await answer("a", { description: "Alpha part", quantity: 5 });

    await vi.waitFor(() => expect(description()).toBe("Alpha part"));
  });

  it("never fills from an earlier pick whose answer arrives last", async () => {
    const onFill = vi.fn();
    renderLine({ onFill });
    await pick("Alpha");
    await pick("Beta");
    await answer("b", { description: "Beta part", quantity: 2 });
    await answer("a", { description: "Alpha part", quantity: 5 });

    await vi.waitFor(() => expect(description()).toBe("Beta part"));
    expect(posted("quantity")).toEqual(["2"]);
    expect(onFill).toHaveBeenCalledTimes(1);
    expect(onFill).toHaveBeenCalledWith({
      description: "Beta part",
      quantity: 2
    });
  });

  it("never fills from an earlier pick whose answer arrives first", async () => {
    renderLine();
    await pick("Alpha");
    await pick("Beta");
    await answer("a", { description: "Alpha part", quantity: 5 });
    expect(description()).toBe("Saved");

    await answer("b", { description: "Beta part", quantity: 2 });
    await vi.waitFor(() => expect(description()).toBe("Beta part"));
  });

  it("fills nothing for the value the form opens with", async () => {
    renderLine({ opening: "a" });
    await act(() => new Promise((done) => setTimeout(done, 50)));

    expect(lookups.has("a")).toBe(false);
    expect(description()).toBe("Saved");
    expect(posted("quantity")).toEqual(["7"]);
  });

  it("fills a second answer for the same pick into unchanged fields only", async () => {
    renderLine();
    await pick("Alpha");
    await answer("a", { description: "Alpha part", quantity: 5 });
    await vi.waitFor(() => expect(description()).toBe("Alpha part"));
    await userEvent.clear(screen.getByLabelText("Description"));
    await userEvent.type(screen.getByLabelText("Description"), "Typed");

    lookups.delete("a");
    void client.refetchQueries();
    await answer("a", { description: "Alpha part v2", quantity: 6 });

    await vi.waitFor(() => expect(posted("quantity")).toEqual(["6"]));
    expect(description()).toBe("Typed");
  });

  it("fills nothing and shows what failed, and why, when the lookup fails", async () => {
    const error = vi.spyOn(toast, "error").mockImplementation(() => "");
    renderLine();
    await pick("Alpha");
    await vi.waitFor(() => expect(lookups.has("a")).toBe(true));
    await act(async () => lookups.get("a")!.fail(new Error("offline")));

    await vi.waitFor(() => expect(error).toHaveBeenCalledTimes(1));
    expect(error).toHaveBeenCalledWith(
      "Couldn't load the details",
      expect.objectContaining({ description: expect.anything() })
    );
    expect(description()).toBe("Saved");
  });

  it("puts the fallback in the unchanged fields when the lookup fails", async () => {
    vi.spyOn(toast, "error").mockImplementation(() => "");
    renderLine({ fallback: { description: "", quantity: 1 } });
    await pick("Alpha");
    await userEvent.clear(screen.getByLabelText("Description"));
    await userEvent.type(screen.getByLabelText("Description"), "Typed");
    await vi.waitFor(() => expect(lookups.has("a")).toBe(true));
    await act(async () => lookups.get("a")!.fail(new Error("offline")));

    await vi.waitFor(() => expect(posted("quantity")).toEqual(["1"]));
    expect(description()).toBe("Typed");
  });

  it("looks up again when the value it holds is picked again", async () => {
    renderLine();
    await pick("Alpha");
    await answer("a", { description: "Alpha part", quantity: 5 });
    await vi.waitFor(() => expect(posted("quantity")).toEqual(["5"]));

    lookups.delete("a");
    await pick("Alpha");
    await answer("a", { description: "Alpha part", quantity: 9 });
    await vi.waitFor(() => expect(posted("quantity")).toEqual(["9"]));
  });

  it("never fills from an answer another form got", async () => {
    const first = renderLine();
    await pick("Alpha");
    await answer("a", { description: "Customer A's price", quantity: 5 });
    await vi.waitFor(() => expect(posted("quantity")).toEqual(["5"]));
    first.unmount();

    lookups.delete("a");
    renderLine();
    await pick("Alpha");
    await vi.waitFor(() => expect(lookups.has("a")).toBe(true));
    expect(description()).toBe("Saved");
  });

  it("shows a form's own error message in place of the default", async () => {
    const error = vi.spyOn(toast, "error").mockImplementation(() => "");
    renderLine({ errorMessage: "Failed to load item details" });
    await pick("Alpha");
    await vi.waitFor(() => expect(lookups.has("a")).toBe(true));
    await act(async () => lookups.get("a")!.fail(new Error("offline")));

    await vi.waitFor(() =>
      expect(error).toHaveBeenCalledWith(
        "Failed to load item details",
        expect.objectContaining({ description: expect.anything() })
      )
    );
  });

  it("marks the picker busy while the lookup runs, and not after", async () => {
    renderLine();
    const trigger = screen.getByRole("combobox");
    expect(trigger.getAttribute("aria-busy")).toBeNull();

    await pick("Alpha");
    await vi.waitFor(() =>
      expect(trigger.getAttribute("aria-busy")).toBe("true")
    );
    await answer("a", { description: "Alpha part", quantity: 5 });
    await vi.waitFor(() =>
      expect(trigger.getAttribute("aria-busy")).toBeNull()
    );
  });
});

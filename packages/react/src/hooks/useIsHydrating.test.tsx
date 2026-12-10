// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// @vitest-environment jsdom

import { act } from "react";
import { createRoot, hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { useHydratedValue, useIsHydrating } from "./useIsHydrating";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

function hydrate(element: React.ReactElement) {
  const container = document.createElement("div");
  container.innerHTML = renderToString(element);
  const onRecoverableError = vi.fn();
  return { container, onRecoverableError };
}

it("is true while hydrating and never re-renders the component", async () => {
  const seen: boolean[] = [];
  function Probe() {
    seen.push(useIsHydrating());
    return null;
  }
  const { container, onRecoverableError } = hydrate(<Probe />);
  seen.length = 0;

  await act(async () => {
    hydrateRoot(container, <Probe />, { onRecoverableError });
  });

  expect(seen).toEqual([true]);
  expect(onRecoverableError).not.toHaveBeenCalled();
});

it("is false on a client mount", () => {
  const seen: boolean[] = [];
  function Probe() {
    seen.push(useIsHydrating());
    return null;
  }
  act(() => createRoot(document.createElement("div")).render(<Probe />));

  expect(seen).toEqual([false]);
});

it("hydrates the server value, then switches to the client value", async () => {
  const shown: string[] = [];
  function Value({ client }: { client: string }) {
    const value = useHydratedValue("server", client);
    shown.push(value);
    return <span>{value}</span>;
  }
  const { container, onRecoverableError } = hydrate(<Value client="server" />);
  shown.length = 0;

  await act(async () => {
    hydrateRoot(container, <Value client="client" />, { onRecoverableError });
  });

  expect(shown).toEqual(["server", "client"]);
  expect(container.textContent).toBe("client");
  expect(onRecoverableError).not.toHaveBeenCalled();
});

it("shows the client value from the first render on a client mount", () => {
  const shown: string[] = [];
  function Value() {
    const value = useHydratedValue("server", "client");
    shown.push(value);
    return null;
  }
  act(() => createRoot(document.createElement("div")).render(<Value />));

  expect(shown).toEqual(["client"]);
});

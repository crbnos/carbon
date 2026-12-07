// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// @vitest-environment jsdom

import * as Dialog from "@radix-ui/react-dialog";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterAll, expect, it } from "vitest";

// What vitest's teardown leaves of the file's DOM: a CustomEvent that is not
// jsdom's. A dialog's focus timer still pending then throws "parameter 1 is not
// of type 'Event'" (@carbon/config's vitest-setup.ts waits for it).
afterAll(async () => {
  const jsdomCustomEvent = globalThis.CustomEvent;
  globalThis.CustomEvent = class NotJsdom {} as never;
  try {
    await new Promise((resolve) => setTimeout(resolve, 5));
  } finally {
    globalThis.CustomEvent = jsdomCustomEvent;
  }
});

it("a dialog the last test closes gives focus back before the file's DOM goes", () => {
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  act(() =>
    root.render(
      <Dialog.Root open>
        <Dialog.Content aria-describedby={undefined}>
          <Dialog.Title>Edit</Dialog.Title>
        </Dialog.Content>
      </Dialog.Root>
    )
  );
  expect(container.querySelector('[role="dialog"]')?.textContent).toBe("Edit");

  act(() => root.unmount());
  container.remove();
});

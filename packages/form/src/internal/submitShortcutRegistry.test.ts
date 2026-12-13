// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import {
  isSubmitShortcutOwner,
  registerSubmitShortcut,
  shouldSubmitOnShortcut,
  submitShortcutCount,
  unregisterSubmitShortcut
} from "./submitShortcutRegistry";

const formA = {};
const formB = {};

type Guard = Parameters<typeof shouldSubmitOnShortcut>[0];
/** Focus in the Submit's own form, the only Submit mounted. */
const base = (overrides: Partial<Guard> = {}): Guard => ({
  ownForm: formA,
  activeForm: formA,
  activeIsEditable: true,
  activeSubmitCount: 1,
  ownsForm: true,
  ...overrides
});

describe("shouldSubmitOnShortcut", () => {
  it.each<[boolean, string, Partial<Guard>]>([
    [true, "focus is inside its own form", { activeSubmitCount: 3 }],
    [false, "focus is inside another form", { activeForm: formB }],
    [false, "focus is in an editable outside any form", { activeForm: null }],
    [
      true,
      "nothing is focused and it is the only Submit",
      { activeForm: null, activeIsEditable: false }
    ],
    [
      false,
      "nothing is focused and several Submits are mounted",
      { activeForm: null, activeIsEditable: false, activeSubmitCount: 2 }
    ],
    [
      false,
      "it belongs to no form and focus is in one",
      { ownForm: null, activeForm: formB }
    ],
    [false, "another Submit owns its form", { ownsForm: false }]
  ])("answers %s when %s", (fires, _, overrides) => {
    expect(shouldSubmitOnShortcut(base(overrides))).toBe(fires);
  });
});

describe("submit shortcut registry", () => {
  it("counts registrations and drops them on unregister", () => {
    const a = Symbol("a");
    const b = Symbol("b");
    const base = submitShortcutCount();
    registerSubmitShortcut(a, null);
    registerSubmitShortcut(b, null);
    expect(submitShortcutCount()).toBe(base + 2);
    unregisterSubmitShortcut(a);
    expect(submitShortcutCount()).toBe(base + 1);
    unregisterSubmitShortcut(b);
    expect(submitShortcutCount()).toBe(base);
  });
});

describe("one shortcut owner per form", () => {
  it("only the first-mounted active Submit of a form owns it", () => {
    const first = Symbol("first");
    const second = Symbol("second");
    const form = {} as HTMLFormElement;
    registerSubmitShortcut(first, form);
    registerSubmitShortcut(second, form);
    try {
      expect(isSubmitShortcutOwner(first, form)).toBe(true);
      expect(isSubmitShortcutOwner(second, form)).toBe(false);
    } finally {
      unregisterSubmitShortcut(first);
      unregisterSubmitShortcut(second);
    }
  });

  it("ownership passes to the next Submit when the owner unmounts", () => {
    const first = Symbol("first");
    const second = Symbol("second");
    const form = {} as HTMLFormElement;
    registerSubmitShortcut(first, form);
    registerSubmitShortcut(second, form);
    try {
      unregisterSubmitShortcut(first);
      expect(isSubmitShortcutOwner(second, form)).toBe(true);
    } finally {
      unregisterSubmitShortcut(first);
      unregisterSubmitShortcut(second);
    }
  });

  it("a null form never owns the shortcut", () => {
    const a = Symbol("a");
    registerSubmitShortcut(a, null);
    try {
      expect(isSubmitShortcutOwner(a, null)).toBe(false);
    } finally {
      unregisterSubmitShortcut(a);
    }
  });
});

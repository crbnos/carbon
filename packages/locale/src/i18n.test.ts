// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { afterEach, describe, expect, it, vi } from "vitest";
import { createI18n } from "./i18n";

// Lingui compiles a message at runtime only outside production, so these fail
// in production alone unless `createI18n` registers the compiler.
describe("a message missing from the catalog, in production", () => {
  afterEach(() => vi.unstubAllEnvs());

  const text = (message: string, values: Record<string, unknown>) => {
    vi.stubEnv("NODE_ENV", "production");
    return createI18n("en", {})._({ id: "missing", message, values });
  };

  it("shows its English text with the placeholders filled", () => {
    expect(text("Delete {name}?", { name: "Widget" })).toBe("Delete Widget?");
  });

  it("shows the plural form for the count", () => {
    const message = "{count, plural, one {# job} other {# jobs}}";
    expect(text(message, { count: 1 })).toBe("1 job");
    expect(text(message, { count: 2 })).toBe("2 jobs");
  });
});

describe("createI18n", () => {
  it("prefers the catalog's text to the English in the code", () => {
    const i18n = createI18n("de", { greeting: ["Hallo ", ["name"]] });
    const message = { id: "greeting", message: "Hello {name}" };
    expect(i18n._({ ...message, values: { name: "Ada" } })).toBe("Hallo Ada");
  });
});

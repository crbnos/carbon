// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { snippets } from "../findings";
import { linguiMacroMisuse } from "./lingui-macro-misuse";

describe("lingui-macro-misuse", () => {
  it.each([
    "i18n._(msg`Scrap`)",
    "_( msg`Scrap`)",
    "t(msg({ message: 'Scrap' }))"
  ])("flags a literal message unwrapped by hand: %s", (call) => {
    expect(snippets(linguiMacroMisuse, `const label = ${call};`)).toEqual([
      call
    ]);
  });

  it("flags an apostrophe that quotes a placeholder, in t and in Trans", () => {
    expect(
      snippets(
        linguiMacroMisuse,
        "const hint = t`Press '${key}' to mention`;\nconst more = <Trans>Press '{key}' to mention</Trans>;"
      )
    ).toEqual([expect.stringContaining("Press '"), "Press '"]);
  });

  it.each([
    "const label = i18n._(descriptors[status]);",
    "const { t } = useLingui(); const label = t`Scrap`;",
    "const hint = t`Press '/' or ${key} to mention a part`;",
    "const hint = t`Type '{' for a variable`;",
    "const hint = <Trans>It's {name}</Trans>;"
  ])("accepts %s", (code) => {
    expect(snippets(linguiMacroMisuse, code)).toEqual([]);
  });
});

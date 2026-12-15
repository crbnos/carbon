// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { describe, expect, it } from "vitest";
import { integrations } from "../index";
import { SECRET_KEYS } from "./secrets";

// Without the entry, `resolveIntegrationSecrets` never reads the vault for the
// staged secret: every own-app connect of the integration would end with its
// app missing.
describe("integrations that stage a company's own OAuth app", () => {
  const staging = integrations
    .filter((integration) => "connectStep" in integration)
    .map((integration) => integration.id);

  it("include Ramp", () => {
    expect(staging).toContain("ramp");
  });

  it.each(staging)("%s keeps the staged secret in the vault", (id) => {
    expect(SECRET_KEYS[id]).toContain("pendingApp.clientSecret");
  });
});

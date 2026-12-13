// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { describe, expect, it } from "vitest";
import { z } from "zod";
import { defineIntegration } from "./fns";
import type { IntegrationOptions } from "./types";

const oauthIntegration = (overrides: Partial<IntegrationOptions> = {}) =>
  defineIntegration({
    id: "provider",
    name: "Provider",
    category: "Spend Management",
    logo: () => null,
    shortDescription: "",
    description: "",
    images: [],
    settings: [],
    schema: z.object({}),
    oauth: {
      authUrl: "https://app.provider.example/authorize",
      // The deployment has no app of its own.
      clientId: "",
      redirectUri: "/api/integrations/provider/oauth",
      scopes: [],
      tokenUrl: "https://api.provider.example/token"
    },
    ...overrides
  });

describe("Whether an OAuth integration is offered", () => {
  it("is not offered without the deployment's app", () => {
    expect(oauthIntegration().active).toBe(false);
  });

  // The company can bring its own app in the connect step.
  it("is offered without the deployment's app when it has a connect step", () => {
    expect(
      oauthIntegration({
        connectStep: {
          environments: [
            {
              id: "production",
              label: "Production",
              authUrl: "https://app.provider.example/authorize"
            }
          ],
          carbonAppEnvironment: "production",
          setupEntityTypes: []
        }
      }).active
    ).toBe(true);
  });
});

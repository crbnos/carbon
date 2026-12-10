// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

/**
 * Ramp's environments. A company connects to one, chosen before consent and
 * stored on its connection: tokens and client ids from one do not work in the
 * other. Browser-safe, for the client-bundled `config.tsx`.
 */
export const RAMP_ENVIRONMENTS = ["production", "sandbox"] as const;

export type RampEnvironment = (typeof RAMP_ENVIRONMENTS)[number];

type RampHosts = {
  /** User consent. On the app host: the API host answers "Not Authorized". */
  authorizeUrl: string;
  /** Token exchange, token refresh and every API call. */
  apiHost: string;
};

// docs.ramp.com/developer-api/v1/authorization and /developer-api/v1/sandbox.
const RAMP_HOSTS: Record<RampEnvironment, RampHosts> = {
  production: {
    authorizeUrl: "https://app.ramp.com/v1/authorize",
    apiHost: "https://api.ramp.com"
  },
  sandbox: {
    authorizeUrl: "https://demo.ramp.com/v1/authorize",
    apiHost: "https://demo-api.ramp.com"
  }
};

export function isRampEnvironment(value: unknown): value is RampEnvironment {
  return RAMP_ENVIRONMENTS.includes(value as RampEnvironment);
}

/**
 * The environment a stored connection was made in. A connection stored before
 * the choice existed has none, and was made in production.
 */
export function rampEnvironmentOf(stored: unknown): RampEnvironment {
  return stored === "sandbox" ? "sandbox" : "production";
}

/** The Ramp hosts of a stored environment. */
export function rampHosts(environment: unknown): RampHosts {
  return RAMP_HOSTS[rampEnvironmentOf(environment)];
}

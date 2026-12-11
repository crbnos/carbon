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

/** The one environment the deployment's own Ramp app is registered in. */
export const RAMP_CARBON_APP_ENVIRONMENT: RampEnvironment = "production";

export function isRampEnvironment(value: unknown): value is RampEnvironment {
  return RAMP_ENVIRONMENTS.includes(value as RampEnvironment);
}

/**
 * The environment of a connection. A connection stored before the choice
 * existed names none, and was made in production.
 */
export function rampEnvironmentOf(
  environment: RampEnvironment | undefined
): RampEnvironment {
  return environment ?? "production";
}

/**
 * The environment stored in a company's raw Ramp metadata, before it is
 * parsed. Only the connect writes it, always as an environment.
 */
export function storedRampEnvironment(metadata: unknown): RampEnvironment {
  const credentials =
    metadata && typeof metadata === "object"
      ? (metadata as { credentials?: unknown }).credentials
      : undefined;
  const environment =
    credentials && typeof credentials === "object"
      ? (credentials as { environment?: unknown }).environment
      : undefined;
  return isRampEnvironment(environment) ? environment : "production";
}

/**
 * What a new grant in `next` does to the company's stored connection: keep
 * its environment's ids, move to the other environment (its ids are cleared),
 * or refuse. A live install moves only after an uninstall, which takes down
 * Carbon's accounting connection and webhook at Ramp; a connect would just
 * forget them and leave them live there.
 */
export function planRampEnvironmentMove(
  stored: { active: boolean; environment: RampEnvironment } | undefined,
  next: RampEnvironment
): "unchanged" | "moved" | "locked" {
  const current = stored?.environment ?? "production";
  if (current === next) return "unchanged";
  return stored?.active ? "locked" : "moved";
}

/** The Ramp hosts of a connection's environment. */
export function rampHosts(environment: RampEnvironment | undefined): RampHosts {
  return RAMP_HOSTS[rampEnvironmentOf(environment)];
}

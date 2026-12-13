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

/**
 * Ramp mappings that link setup Carbon pushed (the chart of accounts, vendors,
 * accounting fields). A connect in the other environment pushes them again,
 * so they are cleared when the company moves. Any other Ramp mapping is a
 * document that synced: a Ramp item imported, or a purchase order or payment
 * request sent.
 */
export const RAMP_SETUP_ENTITY_TYPES = [
  "vendor",
  "account",
  "costCenter",
  "project",
  "costCenterField",
  "projectField"
] as const;

export function isRampEnvironment(value: unknown): value is RampEnvironment {
  return RAMP_ENVIRONMENTS.includes(value as RampEnvironment);
}

/**
 * The environment of a connection or a signed state. One stored or issued
 * before the choice existed names none, and was made in production.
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
  return rampEnvironmentOf(
    isRampEnvironment(environment) ? environment : undefined
  );
}

/**
 * What a new grant in `next` does to the company's stored connection: keep
 * its environment's ids, move to the other environment (its setup ids are
 * cleared), or refuse.
 *
 * - `locked`: the install is live. Only an uninstall takes down Carbon's
 *   accounting connection and webhook at Ramp; a connect would forget them.
 * - `synced`: documents synced in the stored environment. Moving would leave
 *   one environment's data in the books beside the other's, and strand what
 *   Carbon sent there.
 */
export function planRampEnvironmentMove(
  stored:
    | { active: boolean; environment: RampEnvironment; synced: boolean }
    | undefined,
  next: RampEnvironment
): "unchanged" | "moved" | "locked" | "synced" {
  if (rampEnvironmentOf(stored?.environment) === next) return "unchanged";
  if (stored?.active) return "locked";
  return stored?.synced ? "synced" : "moved";
}

/** The Ramp hosts of a connection's environment. */
export function rampHosts(environment: RampEnvironment | undefined): RampHosts {
  return RAMP_HOSTS[rampEnvironmentOf(environment)];
}

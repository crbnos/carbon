// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { z } from "zod";

export type Group =
  | "core"
  | "auth"
  | "email"
  | "stripe"
  | "slack"
  | "google"
  | "xero"
  | "quickbooks"
  | "plaid"
  | "jira"
  | "onshape"
  | "onshapeV2"
  | "ramp"
  | "ai"
  | "assembler"
  | "observability"
  | "dev";

/**
 * A feature is a group that is allowed to be off. It is "half-configured" when
 * some of its `needed` variables are set and others are not.
 */
export const FEATURES = {
  email: "Email",
  stripe: "Stripe",
  slack: "Slack",
  google: "Google",
  xero: "Xero",
  quickbooks: "QuickBooks",
  plaid: "Plaid",
  jira: "Jira",
  onshape: "Onshape",
  onshapeV2: "Onshape V2",
  ramp: "Ramp",
  ai: "AI",
  assembler: "Assembler"
} satisfies Partial<Record<Group, string>>;

type Source = Record<string, string | undefined>;

export type EnvVar = {
  group: Group;
  description: string;
  type?: z.ZodType;
  /** Server-only: reads as "" in the browser. */
  secret?: boolean;
  /** Sent to the browser in `window.env`. */
  browser?: boolean;
  /**
   * "error" stops startup. "warn" is reported and becomes an error in the next
   * release; do not flip one until every deployment sets it (the
   * `deployments-set-required-env` check in @carbon/checks).
   */
  required?: "error" | "warn";
  /** Lifts `required` when it returns true. */
  unless?: (env: Source) => boolean;
  /** Why a set value has no effect here, or undefined when it does; the report warns. */
  ignored?: (env: Source) => string | undefined;
  /** The feature needs this variable to work at all. */
  needed?: boolean;
  /** Deprecated names still read, in order, after the variable's own. */
  aliases?: readonly string[];
};

const url = z.url();
const number = z.coerce.number();

// getAppUrl / getMESUrl and the email sender only fall back to Carbon's own
// production values in a production build, and Carbon Cloud means them.
const cloudOrDev = (env: Source) =>
  env.CARBON_EDITION === "cloud" || env.NODE_ENV !== "production";

const ipv4 = z.ipv4();
const ipEntry = z.union([ipv4, z.ipv6(), z.cidrv4(), z.cidrv6()]);
const hostName = z.hostname();

/** The entries of `WEBHOOK_ALLOWED_PRIVATE_ADDRESSES`, trimmed, empties dropped. */
export function allowedPrivateAddressEntries(raw: string | undefined) {
  return (raw ?? "")
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
}

/**
 * An allow-list entry as the guard compares it, or null when it allows nothing.
 * An IP address or CIDR range stays as written. A host name becomes the host a
 * URL parses it to: lowercase, punycode, no trailing dot. A name a URL reads as
 * an IP address (`0x7f.1`, `10.1`) is refused: write the dotted address.
 */
export function normalizePrivateAddressEntry(entry: string): string | null {
  if (ipEntry.safeParse(entry).success) return entry;
  let url: URL;
  try {
    url = new URL(`http://${entry}`);
  } catch {
    return null;
  }
  const onlyHost =
    url.username === "" &&
    url.password === "" &&
    url.port === "" &&
    url.pathname === "/" &&
    url.search === "" &&
    url.hash === "";
  const host = url.hostname.replace(/\.$/, "");
  if (!onlyHost || ipv4.safeParse(host).success) return null;
  return hostName.safeParse(host).success ? host : null;
}

const define = <const T extends Record<string, EnvVar>>(schema: T) => schema;

export const schema = define({
  // ── core ──────────────────────────────────────────────────────────────────
  NODE_ENV: { group: "core", description: "Node mode", browser: true },
  APP_ENV: {
    group: "core",
    description: "Deployment kind; defaults to NODE_ENV",
    type: z.enum(["production", "preview", "development", "test"]),
    browser: true,
    aliases: ["VERCEL_ENV"]
  },
  // Not typed as a URL yet: the VERCEL_URL it falls back to has no scheme on
  // Vercel and in sst.config.ts.
  APP_URL: {
    group: "core",
    description: "This app's own origin, used in sign-in redirects",
    browser: true,
    aliases: ["VERCEL_URL"]
  },
  ERP_URL: {
    group: "core",
    description: "Public URL of the ERP",
    type: url,
    browser: true,
    required: "warn",
    unless: cloudOrDev
  },
  MES_URL: {
    group: "core",
    description: "Public URL of the MES",
    type: url,
    browser: true,
    required: "warn",
    unless: cloudOrDev
  },
  DOMAIN: {
    group: "core",
    description: "Parent domain shared by the apps (cookies, passkeys)"
  },
  CARBON_EDITION: {
    group: "core",
    description: "community (default), cloud, enterprise or test",
    browser: true
  },
  CONTROLLED_ENVIRONMENT: {
    group: "core",
    description: "true for an ITAR / controlled deployment",
    browser: true
  },
  TENANT_TYPE: {
    group: "core",
    type: z.enum(["single", "multi"]),
    description:
      "single for a deployment one customer owns (BYOC, self-hosted); multi (default) for Carbon Cloud",
    browser: true
  },
  MAINTENANCE_MODE: {
    group: "core",
    description: "true answers every request except /health with a 503"
  },
  SYSTEM_STATUS_URL: {
    group: "core",
    description:
      "URL of a JSON document with the latest version and an announcement",
    type: url
  },
  WEBHOOK_ALLOWED_PRIVATE_ADDRESSES: {
    group: "core",
    description:
      "Comma-separated private addresses webhooks and workflow URL calls may reach: IPs, CIDR ranges (10.20.0.0/16) or host names. Self-hosted only; ignored on Cloud. Unset refuses every private address",
    type: z
      .string()
      .refine(
        (raw) =>
          allowedPrivateAddressEntries(raw).every(
            (entry) => normalizePrivateAddressEntry(entry) !== null
          ),
        {
          message:
            "each entry must be an IP address, a CIDR range or a host name; a malformed entry allows nothing"
        }
      ),
    ignored: (env) =>
      env.CARBON_EDITION === "cloud"
        ? "ignored on Cloud: no company may reach the install's private network"
        : undefined
  },
  INTEGRATION_EARLY_ACCESS_USER_IDS: {
    group: "core",
    description:
      "Comma-separated user ids that can install Coming soon integrations on Cloud. A fallback beside the integration-early-access feature flag until a flags source is live"
  },
  CARBON_FLAGS_ENDPOINT: {
    group: "core",
    description:
      "Feature flags document (flagd JSON): an https: URL to poll (http: only on localhost), or a data: URL loaded once",
    type: url
  },
  CARBON_COMMIT_SHA: {
    group: "core",
    description:
      "Git commit of this build, sent to the flags source as X-Carbon-Commit. Vercel sets it; AWS deploys forward IMAGE_TAG",
    aliases: ["VERCEL_GIT_COMMIT_SHA"]
  },
  CARBON_FLAGS_HEADERS: {
    group: "core",
    description:
      "Request headers for CARBON_FLAGS_ENDPOINT, as k=v pairs separated by commas (the OTEL headers format)",
    secret: true
  },
  DEFAULT_LANGUAGE: {
    group: "core",
    description: "Default UI language (en)",
    browser: true
  },
  DATABASE_URL: {
    group: "core",
    description: "Postgres connection string",
    type: url,
    secret: true,
    required: "error",
    aliases: ["SUPABASE_DB_URL"]
  },
  SUPABASE_URL: {
    group: "core",
    description: "Public URL of the Supabase API",
    type: url,
    browser: true,
    required: "warn"
  },
  SUPABASE_ANON_KEY: {
    group: "core",
    description: "Supabase anonymous key",
    browser: true,
    required: "warn"
  },
  SUPABASE_SERVICE_ROLE_KEY: {
    group: "core",
    description: "Supabase service-role key",
    secret: true,
    required: "error"
  },
  SUPABASE_JWT_SECRET: {
    group: "core",
    description: "Secret that signs Supabase JWTs",
    secret: true,
    // Console operator logins sign a user token with it on every request.
    required: "error"
  },
  SUPABASE_INTERNAL_URL: {
    group: "core",
    description: "In-cluster Supabase URL for server calls",
    type: url
  },
  CARBON_API_URL: {
    group: "core",
    description: "Public URL of the Carbon API; defaults to SUPABASE_URL",
    type: url,
    browser: true
  },
  REDIS_URL: {
    group: "core",
    description: "Redis connection string",
    type: url,
    secret: true,
    required: "error"
  },
  INNGEST_DEV: {
    group: "core",
    description: "Set to use the local Inngest dev server (no keys needed)"
  },
  INNGEST_SIGNING_KEY: {
    group: "core",
    description: "Inngest signing key",
    secret: true,
    required: "error",
    unless: (env) => Boolean(env.INNGEST_DEV)
  },
  INNGEST_EVENT_KEY: {
    group: "core",
    description: "Inngest event key",
    secret: true,
    required: "error",
    unless: (env) => Boolean(env.INNGEST_DEV)
  },
  EXCHANGE_RATES_API_KEY: {
    group: "core",
    description: "Key for the exchange-rates API",
    secret: true
  },
  GOOGLE_PLACES_API_KEY: {
    group: "core",
    description: "Google Places key for address autocomplete",
    browser: true
  },
  GOOGLE_CLIENT_ID: {
    group: "google",
    description: "Google OAuth app client id for workflow integrations",
    browser: true,
    needed: true
  },
  GOOGLE_CLIENT_SECRET: {
    group: "google",
    description: "Google OAuth app client secret for workflow integrations",
    secret: true,
    needed: true
  },
  GOOGLE_OAUTH_REDIRECT_URL: {
    group: "google",
    description: "Google OAuth callback URL for workflow integrations",
    type: url,
    needed: true
  },
  BINDERY_PRESS_API_KEY: {
    group: "core",
    description: "Bindery Press API key",
    secret: true
  },
  GLTFPACK_PATH: {
    group: "core",
    description: "Path to a native gltfpack binary"
  },
  VERCEL: {
    group: "core",
    description: "Set to 1 by Vercel itself; never set it by hand",
    secret: true
  },

  // ── auth ──────────────────────────────────────────────────────────────────
  SESSION_SECRET: {
    group: "auth",
    description: "signs the session cookie",
    secret: true,
    required: "error"
  },
  AUTH_COOKIE_SUFFIX: {
    group: "auth",
    description:
      "Suffix for the auth cookie names when another deployment sets cookies on the same DOMAIN (EU: eu)"
  },
  AUTH_PROVIDERS: {
    group: "auth",
    description: "Comma-separated sign-in methods (email,google,azure)",
    browser: true
  },
  RATE_LIMIT: {
    group: "auth",
    description: "Sign-in attempts allowed per IP every 5 minutes (10)",
    type: number
  },
  TRUSTED_PROXIES: {
    group: "auth",
    description:
      "Proxies in front of the app that append to X-Forwarded-For (1); 2 behind an ALB and Traefik",
    type: number
  },
  BOT_PROTECTION: {
    group: "auth",
    description: "Login bot check: botid, turnstile or none",
    type: z.enum(["botid", "turnstile", "none"])
  },
  CARBON_TEST_SIGN_IN: {
    group: "auth",
    description:
      "Browser tests only: 1 lets a production build on this machine take the DEV_BYPASS_EMAIL sign-in",
    type: z.enum(["1"])
  },
  CLOUDFLARE_TURNSTILE_SITE_KEY: {
    group: "auth",
    description: "Turnstile site key"
  },
  CLOUDFLARE_TURNSTILE_SECRET_KEY: {
    group: "auth",
    description: "Turnstile secret key",
    secret: true
  },
  SUPABASE_AUTH_EXTERNAL_AZURE_CLIENT_ID: {
    group: "auth",
    description: "Azure OAuth client id (also read by GoTrue)",
    secret: true
  },
  SUPABASE_AUTH_EXTERNAL_GOOGLE_CLIENT_ID: {
    group: "auth",
    description: "Google OAuth client id (also read by GoTrue)",
    secret: true
  },

  // ── email ─────────────────────────────────────────────────────────────────
  SMTP_HOST: { group: "email", description: "SMTP server host", needed: true },
  SMTP_PORT: { group: "email", description: "SMTP port (587)", type: number },
  SMTP_USER: { group: "email", description: "SMTP user" },
  SMTP_PASSWORD: { group: "email", description: "SMTP password", secret: true },
  SMTP_FROM: {
    group: "email",
    description: "From address on outgoing email",
    required: "warn",
    unless: (env) => cloudOrDev(env) || Boolean(env.RESEND_DOMAIN)
  },
  RESEND_API_KEY: {
    group: "email",
    description: "Deprecated shorthand for Resend's SMTP; use SMTP_*",
    secret: true
  },
  RESEND_DOMAIN: {
    group: "email",
    description: "Deprecated: sender domain when SMTP_FROM is unset"
  },

  // ── stripe ────────────────────────────────────────────────────────────────
  STRIPE_SECRET_KEY: {
    group: "stripe",
    description: "Stripe secret key",
    secret: true,
    needed: true
  },
  STRIPE_WEBHOOK_SECRET: {
    group: "stripe",
    description: "Signing secret of the platform webhook endpoint",
    secret: true,
    needed: true
  },
  STRIPE_CONNECT_WEBHOOK_SECRET: {
    group: "stripe",
    description: "Signing secret of the Connect webhook endpoint",
    secret: true
  },
  STRIPE_BYPASS_COMPANY_IDS: {
    group: "stripe",
    description: "Company ids that skip billing"
  },
  STRIPE_BYPASS_USER_IDS: {
    group: "stripe",
    description: "User ids that skip billing"
  },

  // ── slack ─────────────────────────────────────────────────────────────────
  SLACK_CLIENT_ID: {
    group: "slack",
    description: "Slack app client id",
    needed: true
  },
  SLACK_CLIENT_SECRET: {
    group: "slack",
    description: "Slack app client secret",
    secret: true,
    needed: true
  },
  SLACK_SIGNING_SECRET: {
    group: "slack",
    description: "Slack request signing secret",
    secret: true
  },
  SLACK_OAUTH_REDIRECT_URL: {
    group: "slack",
    description: "Slack OAuth callback URL",
    type: url
  },
  SLACK_BOT_TOKEN: {
    group: "slack",
    description: "Bot token for Carbon's own Slack workspace",
    secret: true
  },

  // ── xero ──────────────────────────────────────────────────────────────────
  XERO_CLIENT_ID: {
    group: "xero",
    description: "Xero app client id",
    browser: true,
    needed: true
  },
  XERO_CLIENT_SECRET: {
    group: "xero",
    description: "Xero app client secret",
    secret: true,
    needed: true
  },
  XERO_WEBHOOK_SECRET: {
    group: "xero",
    description: "Xero webhook signing key",
    secret: true
  },

  // ── quickbooks ────────────────────────────────────────────────────────────
  QUICKBOOKS_CLIENT_ID: {
    group: "quickbooks",
    description: "Intuit app client id",
    browser: true,
    needed: true
  },
  QUICKBOOKS_CLIENT_SECRET: {
    group: "quickbooks",
    description: "Intuit app client secret",
    secret: true,
    needed: true
  },
  QUICKBOOKS_ENVIRONMENT: {
    group: "quickbooks",
    description: "sandbox or production (default)",
    type: z.enum(["sandbox", "production"])
  },
  QUICKBOOKS_WEBHOOK_SECRET: {
    group: "quickbooks",
    description: "Unused; the webhook reads QUICKBOOKS_WEBHOOK_VERIFIER_TOKEN",
    secret: true
  },

  // ── plaid ─────────────────────────────────────────────────────────────────
  PLAID_CLIENT_ID: {
    group: "plaid",
    description: "Plaid client ID for direct bank feeds",
    secret: true,
    needed: true
  },
  PLAID_SECRET: {
    group: "plaid",
    description: "Plaid secret for the selected environment",
    secret: true,
    needed: true
  },
  PLAID_ENV: {
    group: "plaid",
    description: "sandbox (default) or production",
    type: z.enum(["sandbox", "production"])
  },

  // ── jira ──────────────────────────────────────────────────────────────────
  JIRA_CLIENT_ID: {
    group: "jira",
    description: "Atlassian app client id",
    browser: true,
    needed: true
  },
  JIRA_CLIENT_SECRET: {
    group: "jira",
    description: "Atlassian app client secret",
    secret: true,
    needed: true
  },
  JIRA_OAUTH_REDIRECT_URL: { group: "jira", description: "Unused", type: url },
  JIRA_STATE_SECRET: { group: "jira", description: "Unused", secret: true },

  // ── onshape ───────────────────────────────────────────────────────────────
  ONSHAPE_CLIENT_ID: {
    group: "onshape",
    description: "Onshape sync app client id",
    browser: true,
    needed: true
  },
  ONSHAPE_CLIENT_SECRET: {
    group: "onshape",
    description: "Onshape sync app client secret",
    secret: true,
    needed: true
  },
  ONSHAPE_OAUTH_REDIRECT_URL: {
    group: "onshape",
    description: "Onshape sync app OAuth callback URL",
    type: url
  },

  // ── onshapeV2 (the panel's own Onshape app) ───────────────────────────────
  ONSHAPE_V2_CLIENT_ID: {
    group: "onshapeV2",
    description: "Onshape panel app client id",
    browser: true,
    needed: true
  },
  ONSHAPE_V2_CLIENT_SECRET: {
    group: "onshapeV2",
    description: "Onshape panel app client secret",
    secret: true,
    needed: true
  },
  ONSHAPE_V2_OAUTH_REDIRECT_URL: {
    group: "onshapeV2",
    description: "Onshape panel app OAuth callback URL",
    type: url
  },

  // ── ramp ──────────────────────────────────────────────────────────────────
  RAMP_CLIENT_ID: {
    group: "ramp",
    description:
      "Client id of the deployment's Ramp OAuth app, in Ramp production; optional, as a company can connect its own app",
    browser: true,
    needed: true
  },
  RAMP_CLIENT_SECRET: {
    group: "ramp",
    description: "Client secret of the deployment's Ramp OAuth app",
    secret: true,
    needed: true
  },

  // ── ai ────────────────────────────────────────────────────────────────────
  AI_API_KEY: {
    group: "ai",
    description: "API key for the OpenAI-compatible model provider",
    secret: true,
    aliases: ["OPENAI_API_KEY"]
  },
  AI_BASE_URL: {
    group: "ai",
    description: "Base URL of the model provider",
    type: url
  },
  AI_MODEL: { group: "ai", description: "Model used to extract documents" },
  EXTRACTION_CONFIDENCE_THRESHOLD: {
    group: "ai",
    description: "Minimum confidence to accept an extracted field (0.85)",
    type: number
  },

  // ── assembler ─────────────────────────────────────────────────────────────
  ASSEMBLER_SERVICE_URL: {
    group: "assembler",
    description: "URL of the CAD assembler service",
    type: url,
    needed: true
  },
  ASSEMBLER_SERVICE_API_KEY: {
    group: "assembler",
    description: "API key for the assembler service",
    secret: true,
    needed: true
  },
  ASSEMBLER_JOB_CONCURRENCY: {
    group: "assembler",
    description: "Cap on concurrent assembler jobs",
    type: number
  },
  ASSEMBLER_STORAGE_PUBLIC_URL: {
    group: "assembler",
    description: "Dev only: public tunnel origin for storage URLs",
    type: url
  },

  // ── observability ─────────────────────────────────────────────────────────
  LOG_LEVEL: {
    group: "observability",
    description: "Log level",
    browser: true
  },
  POSTHOG_API_HOST: {
    group: "observability",
    description: "PostHog host",
    browser: true
  },
  POSTHOG_PROJECT_PUBLIC_KEY: {
    group: "observability",
    description: "PostHog project key",
    browser: true
  },
  GTM_URL: { group: "observability", description: "Go-to-market events URL" },
  GTM_EVENTS_API_SECRET_KEY: {
    group: "observability",
    description: "Go-to-market events API key",
    secret: true
  },

  // ── dev ───────────────────────────────────────────────────────────────────
  PORT_API: {
    group: "dev",
    description: "Written by crbn: local API gateway port"
  },
  QUERY_DEVTOOLS: {
    group: "dev",
    description:
      "Set to false to hide the React Query devtools button in development",
    type: z.enum(["true", "false"]),
    browser: true
  }
});

export type EnvName = keyof typeof schema;

export type BrowserEnvName = {
  [K in EnvName]: (typeof schema)[K] extends { browser: true } ? K : never;
}[EnvName];

/** The variable's own value, else the first deprecated alias that is set. */
export function resolve(source: Source, name: EnvName) {
  const { aliases = [] } = schema[name] as EnvVar;
  for (const key of [name, ...aliases]) {
    if (source[key]) return source[key];
  }
  return source[name];
}

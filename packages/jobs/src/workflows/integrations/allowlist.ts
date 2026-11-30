// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { ActivepiecesPiece } from "@carbon/ee/integrations/pieces";
import type { getEnv } from "@carbon/env";
import type { PieceOutputField, PieceOutputSchema } from "./types";

/** A variable `@carbon/env` declares — `getEnv` refuses any other name. */
type EnvName = Parameters<typeof getEnv>[0];

/** What Carbon exposes from a third-party integration piece.
 *
 * Curated on purpose: a usable OAuth integration needs an app we register and get
 * verified with the vendor, so breadth is bounded by that, not by this file. The
 * allowlist — not the piece — decides which actions a workflow can reach.
 *
 * It is the one place the workflow side names a vendor: which env vars hold our OAuth
 * app and how to read back which account authorized are fields on the row below, not
 * branches in shared code. A new vendor still needs its own `defineIntegration` card
 * and its three env vars registered in `@carbon/env` — see the checklist in
 * `.claude/rules/workflow-integrations.md`.
 *
 * **A row names how the piece signs in, in exactly one of two fields.** `oauth`
 * is an OAuth2 consent with Carbon's own app. `credential` is anything else: a
 * credential the company pastes into a form (`SECRET_TEXT`, `BASIC_AUTH`,
 * `CUSTOM_AUTH`), or one secret that a native integration card already stores
 * (Shippo's API key). Spec:
 * `.ai/specs/2026-11-22-workflow-integration-api-key-auth.md`.
 */
/** A reviewed decision about one prop of one action. Written when a piece is
 * allowlisted — which is already a deliberate, human-gated step. */
export interface AllowlistPropOverride {
  /** Keep it out of the ordinary form; it still appears under Advanced. */
  hidden?: boolean;
  /** Drop the prop from the step entirely — neither the form nor Advanced offers it.
   * For props whose non-default value needs a host capability Carbon refuses (send as
   * user, mention the origin flow) or a type Carbon cannot render. A `value` is still
   * sent at run time; a required prop needs one. */
  omit?: boolean;
  /** Sent at RUN time when the node supplies nothing, never stored on the node —
   * so changing our mind here fixes every existing workflow at once. */
  value?: unknown;
  /** Prose the vendor declared as a ShortText (Gmail's email `body`): render the
   * multiline editor with inline variables, as a LongText gets automatically. */
  template?: boolean;
  /** This prose reaches the vendor in a dialect that renders links, so a record
   * dropped in becomes one (`format`) — optionally only while a sibling prop holds
   * one of `equals` (Gmail links only an html body). Reviewed per action like
   * `omit`, and pinned with the version: it asserts how THIS vendor renders text. */
  links?: {
    format: "slack" | "html";
    when?: { input: string; equals: readonly string[] };
  };
}

/** The piece auth kinds a company fills in itself, as opposed to an OAuth consent. */
export type PastedAuthType = "SECRET_TEXT" | "BASIC_AUTH" | "CUSTOM_AUTH";

/**
 * How a non-OAuth piece gets its credential.
 *
 * - Pasted: a form built from the piece's own auth declaration, one
 *   `integrationConnection` row per account, the value in the Vault.
 * - Native: one secret of a native integration card (`companyIntegration` +
 *   its Vault bag), read through `resolveIntegrationSecrets`. The company enters
 *   it once, on that card. No connection row exists; the step's connection input
 *   holds `nativeConnectionId(integration)`.
 */
export type AllowlistCredential =
  | { type: PastedAuthType; integration?: undefined }
  | {
      type: "SECRET_TEXT";
      /** The native card's id (`companyIntegration.id`). */
      integration: string;
      /** The key in that card's resolved secrets. */
      secret: string;
    };

/**
 * The NAMES of the env vars holding Carbon's OAuth app for a vendor — never the
 * values. The allowlist is imported by build-time catalog scripts, which must never
 * carry a secret, and by the browser-safe settings config indirectly.
 */
export interface AllowlistOAuth {
  clientIdEnv: EnvName;
  clientSecretEnv: EnvName;
  redirectUrlEnv: EnvName;
  /** Consent endpoint to use instead of the piece's `authUrl` — for a piece that bakes
   * extra requests (Slack's `user_scope=`) into its URL. */
  authUrl?: string;
  /** Scopes to request instead of the piece's full list. Must cover every allowlisted
   * action and the `options()` its dropdowns call. */
  scope?: readonly string[];
}

interface AllowlistEntryBase {
  package: string;
  /** The EXACT version, no range prefix — `assertPinnedVersions` holds this and
   * package.json together, so an upstream release can never silently change code we
   * execute against a customer's account. */
  version: string;
  label: string;
  /** Which of the piece's actions we expose — names only. An action's INPUTS are
   * read from the piece's own `props` (`properties.ts`) and its OUTPUTS from its
   * `outputSchema` (`outputs.ts`) at catalog generation; neither is declared here.
   * The `props` block below only OVERRIDES what the piece declares. */
  actions: readonly string[];
  /**
   * The output of each action whose piece declares no `outputSchema` (about 8% of
   * pieces declare one). The same shape a piece declares, so `getPieceActions`
   * hands it on as if the piece had. A row and a piece that BOTH describe one
   * action fail the catalog: a stale copy here must not hide the vendor's own.
   */
  outputs?: Record<string, PieceOutputSchema>;

  /**
   * How to read back which account authorized, so a company with two connections
   * can tell them apart. Either a field of a GET on the vendor's identity endpoint,
   * or a dot path into the token response itself (Slack returns `team.name`).
   * Optional: a vendor with neither just shows the connection's own name.
   */
  accountLabel?: { url: string; field: string } | { path: string };
  /**
   * Workspace facts to keep on the connection, as `{ metadataKey: tokenResponsePath }`.
   * Slack's token response carries the team, the bot user and the incoming-webhook
   * channel the person picked; the Assistant reads those off the connection. Google
   * records the granted `scope` string, which is what lets `missingScopes` turn a
   * later scope change into "Reconnect needed". Only the listed paths are copied —
   * a token is never among them.
   */
  metadata?: Record<string, string>;
  /** Per-action prop overrides, keyed by action then prop. Only for a vendor
   * default that is WRONG for us — the generic rules in `visibility.ts` handle
   * merely-uninteresting fields with no per-action data. */
  props?: Record<string, Record<string, AllowlistPropOverride>>;
  /** Per-action: sort the list's items earliest first, before the size cap, by
   * the moment at these paths in the vendor's own element (first present wins).
   * For a vendor that returns results in no useful order (Google's events.list
   * groups a recurring series' instances together), the cap would otherwise
   * cut whole event types instead of the far future. */
  sortItemsBy?: Record<string, readonly string[]>;
}

/** A row signs in through exactly one of `oauth` and `credential` — a type error
 * otherwise, so no code path has to decide which one wins. */
export type AllowlistEntry = AllowlistEntryBase &
  (
    | { oauth: AllowlistOAuth; credential?: undefined }
    | { oauth?: undefined; credential: AllowlistCredential }
  );

/** The connection-input value of a step whose piece reads a native card's secret.
 * There is no connection row, so this is the one id the step can hold. */
export function nativeConnectionId(integration: string): string {
  return `integration:${integration}`;
}

/**
 * Whether the piece keeps its own accounts in `integrationConnection` — an OAuth or
 * a pasted credential. A native-credential piece does not: its card is the native
 * integration's, with that card's own settings, health and uninstall. Every
 * piece-card behaviour (the Accounts tab, piece health, the connect routes, the
 * uninstall revoke) asks this first.
 */
export function usesConnections(entry: AllowlistEntry): boolean {
  return entry.credential?.integration === undefined;
}

/**
 * WHAT BIT US adding the first three pieces (Google Calendar, Slack, Gmail) — none of
 * them connected on the first try. Read this before adding a fourth; the rule's
 * "Adding a piece" checklist has the steps, this is the why behind each one.
 *
 *  1. `companyIntegration.id` is an FK to `integration.id`, so a card with no
 *     `integration` row FAILS the consent callback on its "installed" write — after
 *     the token is already in the vault. Every piece needs the one-row migration
 *     (the `INSERT INTO "integration"` at the end of
 *     `20261026151302_workflow-integration-connections.sql`). Gmail, 2026-09-01.
 *  2. Google canonicalises scopes: request `email` and the token response's `scope`
 *     says `https://www.googleapis.com/auth/userinfo.email` (plus an unrequested
 *     `openid`). `missingScopes(granted, required)` then never matches, and the
 *     account reads "Reconnect needed" the moment it connects. Only ever list the
 *     full `https://www.googleapis.com/auth/…` URLs here; never a short alias, even
 *     when the piece's own list uses one. Calendar escaped only because its first
 *     rows predate scope recording (`metadata: {}` → grants unknown → never flagged).
 *  3. Slack's piece bakes `user_scope=` into its `authUrl` (a personal user token we
 *     never use) and asks for 30 bot scopes: override BOTH `authUrl` and `scope`.
 *  4. A required prop WITH a vendor default is hidden from the form but must still be
 *     SENT — the piece reads `propsValue.x` unguarded (`event_types.length` crashed).
 *     `visibility.ts` does this for you; an `omit` on a required prop needs a `value`.
 *  5. Google issues a refresh token only with `access_type=offline` AND
 *     `prompt=consent`, and omits it from refresh responses: `buildConsentUrl` sets
 *     both, `resolveConnectionAuth` carries the stored one forward. Do not "simplify".
 *  6. A PostgREST failure is a plain object: `err instanceof Error` is false and
 *     `err.message` reads as "" — the callback once logged `name=object detail=` for
 *     pitfall 1. Log the JSON of a non-Error, always.
 *  7. The card's "Coming soon" is decided client-side from `window.env`: a new
 *     client id must be in `getBrowserEnv()` AND the root loader's hand-built `env`
 *     object (`.ai/lessons.md` "A browser-safe env flag isn't live until…").
 *  8. `pnpm-workspace.yaml` `minimumReleaseAge` (3 days) refuses a piece version
 *     published this week; pin the previous one and compare the action you expose.
 *  9. A token has ONE reader (`resolveConnectionAuth` / `readConnectionAccessToken`).
 *     Reading it off a column or `metadata` returns `undefined` silently — Slack DMs
 *     went dark for weeks that way (`.ai/lessons.md` "Secret material is read
 *     through ONE reader").
 * 10. `markIntegrationInstalled` inserts-or-reactivates and NEVER rewrites an
 *     existing row's `metadata`; a second account on an installed card must not
 *     reset settings that are not the callback's to touch.
 * 11. Any vitest file whose import chain reaches `@carbon/auth` needs the server env
 *     (`.env.local` sourced) or it fails at IMPORT with "INNGEST_SIGNING_KEY is not
 *     set" — mock the sibling module instead (`actions/integration.test.ts` does).
 * 12. A vendor's `ARRAY` prop (To, CC, attendees) is `list<string>`, and the builder
 *     used to treat EVERY list as "wire it from an earlier step" — so the To field
 *     of an email offered a variable picker and no way to type an address. Lists
 *     of plain text are a chip field now — one chip per address (`fields/control.ts`).
 * 13. Vendors declare prose as `ShortText` (Gmail's `body`) and the builder rendered
 *     a one-line box. `LongText` maps to `template: true` automatically; a
 *     `ShortText` that is really prose needs `template: true` in `props` here.
 * 14. Google's OAuth verification does a STRING MATCH between the scopes an app
 *     actually sends in `scope=` and the ones registered on the Cloud Console's Data
 *     Access screen — and rejects any scope broader than the calls the app makes.
 *     Editing `oauth.scope` for a Google piece is therefore never a code-only change:
 *     the Console list must be edited to match exactly, and a scope not demonstrated
 *     on video is refused. Pick the narrowest scope that covers each endpoint, and
 *     name the endpoint next to it — Calendar's row below does. Sept 2026.
 */
/** Shippo's Address object (`to_address`, `from_address` of an Order). */
const SHIPPO_ADDRESS: readonly PieceOutputField[] = [
  { key: "name", label: "Name" },
  { key: "company", label: "Company" },
  { key: "street1", label: "Street" },
  { key: "street2", label: "Street 2" },
  { key: "city", label: "City" },
  { key: "state", label: "State" },
  { key: "zip", label: "ZIP code" },
  { key: "country", label: "Country" },
  { key: "phone", label: "Phone" },
  { key: "email", label: "Email" }
];

/**
 * Shippo's Order object, as `POST /orders` and `GET /orders/{id}` return it
 * (docs.goshippo.com, API version 2018-02-08). Money and weight are TEXT in
 * Shippo's own schema, so they stay text here. `transactions` is left out: its
 * items carry "a limited number of fields" Shippo does not list, and `result`
 * still holds them.
 */
const SHIPPO_ORDER: PieceOutputSchema = {
  fields: [
    { key: "object_id", label: "Order ID" },
    { key: "order_number", label: "Order number" },
    { key: "order_status", label: "Order status" },
    { key: "placed_at", label: "Placed at" },
    { key: "notes", label: "Notes" },
    { key: "shipping_method", label: "Shipping method" },
    { key: "shipping_cost", label: "Shipping cost" },
    { key: "shipping_cost_currency", label: "Shipping cost currency" },
    { key: "subtotal_price", label: "Subtotal price" },
    { key: "total_tax", label: "Total tax" },
    { key: "total_price", label: "Total price" },
    { key: "currency", label: "Currency" },
    { key: "weight", label: "Total weight" },
    { key: "weight_unit", label: "Weight unit" },
    { key: "to_address", label: "Recipient", children: SHIPPO_ADDRESS },
    { key: "from_address", label: "Sender", children: SHIPPO_ADDRESS },
    {
      key: "line_items",
      label: "Line items",
      listItems: [
        { key: "title", label: "Title" },
        { key: "sku", label: "SKU" },
        { key: "quantity", label: "Quantity", format: "number" },
        { key: "total_price", label: "Total price" },
        { key: "currency", label: "Currency" },
        { key: "weight", label: "Weight" },
        { key: "weight_unit", label: "Weight unit" }
      ]
    }
  ],
  itemLabel: "Order"
};

/**
 * Shippo's Transaction object — a bought label — as `GET /transactions/{id}`
 * returns it. `rate` is left out: Shippo's schema says it is either a rate id or
 * a rate object, and does not say which a GET returns.
 */
const SHIPPO_LABEL: PieceOutputSchema = {
  fields: [
    { key: "object_id", label: "Label ID" },
    { key: "status", label: "Status" },
    { key: "tracking_number", label: "Tracking number" },
    { key: "tracking_status", label: "Tracking status" },
    { key: "tracking_url_provider", label: "Tracking URL", format: "url" },
    { key: "eta", label: "Estimated arrival" },
    { key: "label_url", label: "Label URL", format: "url" },
    { key: "label_file_type", label: "Label file type" },
    {
      key: "commercial_invoice_url",
      label: "Commercial invoice URL",
      format: "url"
    },
    { key: "object_created", label: "Created at", format: "datetime" }
  ],
  itemLabel: "Shipping label"
};

// Keyed by the shared piece-name union rather than string, and NOT Partial:
// a name added to `ActivepiecesPiece` without an entry here refuses to compile,
// as does an entry whose key the union does not know. Runtime piece names come
// from stored node data and go through `allowlistEntry` below instead.
export const PIECE_ALLOWLIST: Record<ActivepiecesPiece, AllowlistEntry> = {
  "google-calendar": {
    package: "@activepieces/piece-google-calendar",
    version: "0.10.3",
    label: "Google Calendar",
    actions: ["create_google_calendar_event", "google_calendar_get_events"],
    oauth: {
      clientIdEnv: "GOOGLE_CLIENT_ID",
      clientSecretEnv: "GOOGLE_CLIENT_SECRET",
      redirectUrlEnv: "GOOGLE_OAUTH_REDIRECT_URL",
      // The piece's own list ends in the alias `email`. Google grants it as
      // `…/auth/userinfo.email`, so a connection made with the alias in the
      // required list reads as "Reconnect needed" forever (pitfall 2 above).
      // Canonical spelling, and the NARROWEST scope per call the two allowlisted
      // actions actually make — Google's OAuth review rejects anything broader
      // (pitfall 14 below):
      //   • calendar.events           create + list events on ONE calendar
      //                                (POST/GET /calendars/{id}/events — both actions)
      //   • calendar.calendarlist.readonly  name the calendars in the picker
      //                                (GET /users/me/calendarList — the dropdown only).
      // NOT calendar.readonly: that reads every event on every calendar, and the
      // picker only needs their names.
      scope: [
        "https://www.googleapis.com/auth/calendar.events",
        "https://www.googleapis.com/auth/calendar.calendarlist.readonly",
        "https://www.googleapis.com/auth/userinfo.email"
      ]
    },
    accountLabel: {
      url: "https://www.googleapis.com/oauth2/v2/userinfo",
      field: "email"
    },
    // Google reports the granted scopes too; recorded so a future scope change
    // can be detected the same way as Slack's.
    metadata: { scopes: "scope" },
    // events.list without `orderBy` groups a series' expanded instances into one
    // block; chronological is the only order a calendar question means.
    // An all-day event has `start.date` and no `start.dateTime`.
    sortItemsBy: {
      google_calendar_get_events: ["start.dateTime", "start.date"]
    },
    props: {
      google_calendar_get_events: {
        // "Expand Recurring Event?" defaults to FALSE upstream, and an unexpanded
        // recurring event carries the SERIES start date — so a workflow asking for
        // "events tomorrow" silently misses every recurring meeting. Nearly every
        // workflow wants it on, and the vendor's default is simply wrong for us.
        singleEvents: { hidden: true, value: true }
      }
    }
  },
  // One Slack card and one consent serve both the Carbon Assistant and workflow
  // steps; the Assistant reads the oldest Active connection (`getSlackWorkspace`).
  slack: {
    package: "@activepieces/piece-slack",
    version: "0.17.9",
    label: "Slack",
    actions: [
      "send_channel_message",
      "send_direct_message",
      "slack-find-user-by-email",
      "slack-create-channel"
    ],
    oauth: {
      clientIdEnv: "SLACK_CLIENT_ID",
      clientSecretEnv: "SLACK_CLIENT_SECRET",
      redirectUrlEnv: "SLACK_OAUTH_REDIRECT_URL",
      // The piece's own authUrl carries `user_scope=` — a personal user token we never use.
      authUrl: "https://slack.com/oauth/v2/authorize",
      scope: [
        // Assistant: slash commands, issue threads, DMs
        "assistant:write",
        "chat:write.public",
        "commands",
        "files:read",
        "im:history",
        "incoming-webhook", // Slack's channel picker → the Assistant's channel
        "team:read",
        // shared
        "chat:write",
        "users:read", // user dropdown
        "users:read.email", // lookupByEmail
        // workflow steps + dropdowns
        "channels:read", // channel dropdown (conversations.list)
        "groups:read",
        "chat:write.customize", // username / icon props
        "im:write", // DM (conversations.open)
        "channels:manage", // create public channel
        "groups:write" // create private channel
      ]
    },
    accountLabel: { path: "team.name" },
    metadata: {
      team_id: "team.id",
      team_name: "team.name",
      bot_user_id: "bot_user_id",
      channel: "incoming_webhook.channel",
      channel_id: "incoming_webhook.channel_id",
      // NOT `incoming_webhook.url`: a webhook URL is a bearer capability, and
      // metadata is readable by every settings admin.
      scopes: "scope" // the granted bot scopes, one comma-separated string
    },
    props: {
      send_channel_message: {
        // Posted as mrkdwn section blocks by the piece, so <url|label> renders.
        text: { links: { format: "slack" } },
        // `false` sends as the user, which needs `auth.data.authed_user` — a user token
        // we do not request.
        sendAsBot: { omit: true, value: true },
        // Reads the host flow context, which Carbon's shim refuses.
        mentionOriginFlow: { omit: true },
        // FILE / JSON have no Carbon input.
        file: { omit: true },
        blocks: { omit: true }
      },
      send_direct_message: {
        text: { links: { format: "slack" } },
        mentionOriginFlow: { omit: true },
        blocks: { omit: true }
      }
    }
  },
  // Same Google OAuth app as Google Calendar; its own card, consent and connections.
  gmail: {
    package: "@activepieces/piece-gmail",
    version: "0.13.0",
    label: "Gmail",
    actions: ["gmail_send_email"],
    oauth: {
      clientIdEnv: "GOOGLE_CLIENT_ID",
      clientSecretEnv: "GOOGLE_CLIENT_SECRET",
      redirectUrlEnv: "GOOGLE_OAUTH_REDIRECT_URL",
      // SEND-ONLY, deliberately. The piece also asks for gmail.readonly and
      // gmail.compose, which Google classes as RESTRICTED: an app holding them must
      // pass an annual third-party CASA security assessment before anyone outside
      // its test users can consent. gmail.send is merely "sensitive" — the same
      // verification tier the Calendar scopes already need. Adding a read or reply
      // action is therefore a compliance decision, not a one-line edit.
      // Canonical URL, not the alias `email` — see pitfall 2 above.
      scope: [
        "https://www.googleapis.com/auth/gmail.send",
        "https://www.googleapis.com/auth/userinfo.email"
      ]
    },
    accountLabel: {
      url: "https://www.googleapis.com/oauth2/v2/userinfo",
      field: "email"
    },
    metadata: { scopes: "scope" },
    props: {
      gmail_send_email: {
        // The piece declares the email body a ShortText. It is the one field an
        // author writes paragraphs into — and the one that links records, but only
        // as html: the MIME composer emits an html part only when body_type = html,
        // and a plain-text part renders markup literally.
        body: {
          template: true,
          links: {
            format: "html",
            when: { input: "body_type", equals: ["html"] }
          }
        },
        // An array of {data,name} FILE objects; Carbon would send list<string>.
        // Deferred with the rest of attachments (needs a file value type).
        attachments: { omit: true },
        // Resolves the thread through messages.list, which needs gmail.readonly.
        in_reply_to: { omit: true },
        // Required-with-default would land it under Advanced, where switching it
        // on calls drafts.create → gmail.compose → 403. Pinned off and out.
        draft: { omit: true, value: false }
      }
    }
  },
  // Signs in with the API key the native Shippo card already stores
  // (`companyIntegration` "shippo", secret `apiKey`) — the company enters it once,
  // and the card's own check (no live key outside production) covers these steps.
  // None of the three actions declares an outputSchema; Shippo's own object
  // schemas stand in (`outputs`).
  shippo: {
    package: "@activepieces/piece-shippo",
    version: "0.1.8",
    label: "Shippo",
    actions: ["create_order", "find_order", "find_shipping_label"],
    credential: {
      type: "SECRET_TEXT",
      integration: "shippo",
      secret: "apiKey"
    },
    outputs: {
      create_order: SHIPPO_ORDER,
      find_order: SHIPPO_ORDER,
      find_shipping_label: SHIPPO_LABEL
    },
    props: {
      create_order: {
        // A JSON array of extra line items: Carbon has no JSON input. An order
        // takes the one line item the form describes.
        additional_line_items: { omit: true }
      }
    }
  }
};

/** The allowlist entry for a piece name that arrives as a STRING — a stored
 * workflow node, a route param. The single place the typed record is widened;
 * an unknown name is `undefined` here rather than a compile error, because the
 * data it comes from cannot be compile-time checked. */
export function allowlistEntry(piece: string): AllowlistEntry | undefined {
  // Own keys only: `__proto__` or `toString` must read as an unknown piece.
  return Object.hasOwn(PIECE_ALLOWLIST, piece)
    ? (PIECE_ALLOWLIST as Record<string, AllowlistEntry>)[piece]
    : undefined;
}

/**
 * Refuses a row whose `version` disagrees with the installed dependency, or whose
 * dependency carries a range. Run by the catalog check — without it `version` would
 * be a comment, since the pin that decides which code runs lives in package.json.
 */
export function assertPinnedVersions(
  dependencies: Record<string, string>
): void {
  const problems: string[] = [];

  for (const [pieceName, entry] of Object.entries(PIECE_ALLOWLIST)) {
    const installed = dependencies[entry.package];
    if (installed === undefined) {
      problems.push(`${pieceName}: ${entry.package} is not a dependency.`);
    } else if (installed !== entry.version) {
      problems.push(
        `${pieceName}: the allowlist says ${entry.package}@${entry.version}, package.json says ${installed}.`
      );
    }
  }

  if (problems.length > 0) throw new Error(problems.join("\n"));
}

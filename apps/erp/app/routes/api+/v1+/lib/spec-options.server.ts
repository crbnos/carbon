// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The OpenAPI document options for the Carbon API spec — extracted from the
// openapi.json route so the mechanics test asserts on the REAL options rather
// than a copy that could drift.

import { getAppUrl } from "@carbon/env";
import type { OpenAPI, OpenAPIGeneratorGenerateOptions } from "@orpc/openapi";

export function specOptions(): OpenAPIGeneratorGenerateOptions {
  return {
    info: {
      title: "Carbon API",
      version: "1.0.0",
      description:
        "Carbon's service-layer API — read and write your manufacturing data the safe way."
    },
    servers: [{ url: `${getAppUrl() || ""}/api/v1` }],
    // ONE documented way in: `Authorization: Bearer crbn_…` — the convention every
    // doc sample and the rest.carbon.ms proxy use, and what generated SDKs will
    // configure. The server also accepts the raw internal `carbon-key` header
    // (authenticate.server.ts) as a compatibility alias, deliberately NOT declared
    // here: a spec that says "either way" gives every generated client two auth
    // stories instead of one.
    security: [{ bearerAuth: [] }],
    components: {
      securitySchemes: {
        bearerAuth: {
          type: "http",
          scheme: "bearer",
          description: "A Carbon API key (`crbn_…`) sent as a Bearer token."
        }
      }
    }
  };
}

const ERROR_SCHEMA: OpenAPI.SchemaObject = {
  type: "object",
  description:
    "An operation's refusal. `message` is written for a person; `data.category` names the kind of refusal.",
  properties: {
    defined: { type: "boolean" },
    code: { type: "string", examples: ["NOT_FOUND"] },
    status: { type: "integer", examples: [404] },
    message: { type: "string", examples: ["Job not found"] },
    data: {
      type: "object",
      properties: {
        category: {
          type: "string",
          enum: [
            "validation",
            "entitlement",
            "forbidden",
            "notFound",
            "conflict",
            "rule",
            "rateLimited",
            "internal",
            "unavailable"
          ]
        },
        title: {
          type: "string",
          description:
            "The headline to show above the reason: the operation's own message, or on an access refusal the generic sentence, while `message` names the pages."
        },
        reason: {
          type: "object",
          description:
            'Why the call was refused: a `code` and the names it needs in `values`. For `needsAccess`, `values` is `{ pages: [{ page, level }], match: "all" | "any" }`: the pages the caller needs, every one or any one.'
        },
        field: {
          type: "string",
          description: "The one input field the refusal names."
        },
        fields: {
          type: "array",
          items: { type: "string" },
          description: "Every input field the refusal names."
        },
        value: {
          type: "string",
          description: "The value the caller sent for `field`."
        },
        record: {
          type: "string",
          description: "The record the call was for (its readable id or id)."
        },
        issues: {
          type: "array",
          items: { type: "object" },
          description:
            "Input validation failures, each with its `path` and `message`."
        }
      }
    }
  },
  required: ["code", "status", "message"]
};

const json = {
  "application/json": { schema: { $ref: "#/components/schemas/Error" } }
} satisfies Record<string, OpenAPI.MediaTypeObject>;
const text = {
  "text/plain": { schema: { type: "string" } }
} satisfies Record<string, OpenAPI.MediaTypeObject>;

// What an operation's `responses` holds: openapi-types merges its 3.0 and 3.1
// operation types there, so this is narrower than `OpenAPI.ResponsesObject`.
type Responses = NonNullable<
  NonNullable<OpenAPI.PathItemObject["get"]>["responses"]
>;

/**
 * The responses besides 200. An operation's refusal is a JSON `Error`; the
 * API key check runs before any operation and answers in plain text.
 */
const ERROR_RESPONSES: Responses = {
  "400": {
    description: "The input is invalid; `message` names each field.",
    content: json
  },
  "401": { description: "No API key, or not a valid one.", content: text },
  "402": {
    description: "The company's plan does not include this.",
    content: json
  },
  "403": {
    description:
      "The key or its creator lacks the permission (JSON from the operation, text from the key's scopes).",
    content: { ...json, ...text }
  },
  "404": {
    description: "The record does not exist, or belongs to another company.",
    content: json
  },
  "409": {
    description: "The record changed since it was read; read it again.",
    content: json
  },
  "422": {
    description: "Refused by a business rule; `message` says which.",
    content: json
  },
  "429": {
    description: "Rate limited; wait for `Retry-After` seconds.",
    content: text
  },
  "500": {
    description: "An internal failure; the detail is logged, not returned.",
    content: json
  },
  "503": {
    description: "A service the operation needs is unavailable; retry.",
    content: json
  }
};

const HTTP_METHODS = [
  "get",
  "put",
  "post",
  "delete",
  "options",
  "head",
  "patch",
  "trace"
] as const;

/**
 * Adds the shared `Error` schema and every error response to each operation;
 * a response the operation already defines is kept.
 */
export function withErrorResponses(spec: OpenAPI.Document): OpenAPI.Document {
  spec.components = {
    ...spec.components,
    schemas: { ...spec.components?.schemas, Error: ERROR_SCHEMA }
  };
  for (const item of Object.values(spec.paths ?? {})) {
    for (const method of HTTP_METHODS) {
      const operation = item?.[method];
      if (operation) {
        operation.responses = { ...ERROR_RESPONSES, ...operation.responses };
      }
    }
  }
  return spec;
}

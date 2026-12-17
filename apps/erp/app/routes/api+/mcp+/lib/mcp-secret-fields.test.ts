// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import metadata from "~/routes/api+/mcp+/lib/tool-metadata.json";

// A response field is sent to every API and MCP caller of the operation.
// A stored secret's hash has no use outside the server, so none returns one.
const SECRET_FIELDS = ["keyHash"];

type Tool = { name: string; responseSchema?: unknown };

function fieldNames(schema: unknown): string[] {
  if (!schema || typeof schema !== "object") return [];
  if (Array.isArray(schema)) return schema.flatMap(fieldNames);
  const { properties, ...rest } = schema as Record<string, unknown>;
  const own =
    properties && typeof properties === "object"
      ? Object.keys(properties).concat(
          Object.values(properties).flatMap(fieldNames)
        )
      : [];
  return own.concat(Object.values(rest).flatMap(fieldNames));
}

describe("operation responses", () => {
  it("return no stored secret's hash", () => {
    const leaks = (metadata.tools as Tool[]).flatMap((tool) =>
      fieldNames(tool.responseSchema)
        .filter((field) => SECRET_FIELDS.includes(field))
        .map((field) => `${tool.name}.${field}`)
    );
    expect(leaks).toEqual([]);
  });
});

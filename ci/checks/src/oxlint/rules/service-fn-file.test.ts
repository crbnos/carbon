// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { findings, snippets } from "../findings";
import { serviceFnFile } from "./service-fn-file";

describe("service-fn-file", () => {
  it("accepts service functions, types and plain constants", () => {
    expect(
      snippets(
        serviceFnFile,
        `import { z } from "zod";
type Line = { id: string };
const logger = getLogger("erp", "sales");
const CLOSED = new Set(["Closed"]);
/** Send a quote. @mcp */
export const sendQuote = defineServiceFn({ input: z.object({}), permission: "employee", async run() {} });
export const getQuote = defineServiceFn(quoteDefinition);`
      )
    ).toEqual([]);
  });

  it("flags a helper function, a function-valued const and a class, exported or not", () => {
    expect(
      snippets(
        serviceFnFile,
        `export async function lookup() {}
function local() {}
const toRow = (x: number) => x;
class Cache {}`
      )
    ).toEqual(["lookup", "local", "toRow", "Cache"]);
  });

  it("flags an export that is not a service function, and an unexported one", () => {
    expect(
      snippets(
        serviceFnFile,
        `export const LIMIT = 5;
const hidden = defineServiceFn({});
export { thing } from "./x";`
      )
    ).toEqual(["LIMIT", "hidden", 'export { thing } from "./x";']);
  });

  it('flags permission {}: membership is written "employee"', () => {
    expect(
      findings(
        serviceFnFile,
        `export const getUnits = defineServiceFn({ input: z.object({}), permission: {}, async run() {} });
export const getNames = defineServiceFn({ input: z.object({}), permission: { view: "parts" }, async run() {} });`
      )
    ).toEqual([
      {
        line: 1,
        snippet: "permission: {}",
        message: expect.stringContaining("getUnits: permission {} reads as")
      }
    ]);
  });
});

// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { serviceSchemasFile } from "./service-schemas.js";

describe("serviceSchemasFile", () => {
  it("is the same for two dumps of one schema, and holds no psql command", () => {
    const dump = (token: string, version: string) =>
      `--\n-- PostgreSQL database dump\n--\n\n\\restrict ${token}\n\n-- Dumped from database version ${version}\n-- Dumped by pg_dump version ${version}\n\nCREATE SCHEMA auth;\n\n\n\\unrestrict ${token}\n`;
    const file = serviceSchemasFile(dump("aB1", "17.6"));
    expect(serviceSchemasFile(dump("zY9", "17.7"))).toBe(file);
    expect(file).toContain("CREATE SCHEMA auth;");
    expect(file).not.toMatch(/^\\/m);
  });
});

// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ensureStack, parseBehaviorResult } from "./behavior";
import type { Shell } from "./types";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "behavior-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** A shell where curl to specific URLs returns a chosen HTTP code; others refuse. */
function curlShell(codes: Record<string, string>): Shell {
  return (cmd: string) => {
    const m = cmd.match(/curl .*'([^']+)'/);
    const url = m?.[1];
    if (url && codes[url]) return { ok: true, output: codes[url] };
    return { ok: false, output: "000" }; // connection refused
  };
}

describe("ensureStack", () => {
  const log = () => undefined;

  it("falls back to the localhost backend when portless is unreachable", () => {
    writeFileSync(
      join(dir, ".env.local"),
      "ERP_URL=https://erp.x.dev\nPORT_ERP=61934\n"
    );
    const out = ensureStack(
      dir,
      curlShell({ "http://localhost:61934": "200" }),
      log
    );
    expect(out).toEqual({ baseUrl: "http://localhost:61934" });
  });

  it("blocks when no URL answers even after a boot attempt", () => {
    writeFileSync(join(dir, ".env.local"), "ERP_URL=https://erp.x.dev\n");
    const out = ensureStack(dir, curlShell({}), log);
    expect("blocked" in out && out.blocked).toContain("not reachable");
  });

  it("blocks when .env.local has no ERP URL at all", () => {
    writeFileSync(join(dir, ".env.local"), "SOMETHING=else\n");
    const out = ensureStack(dir, curlShell({}), log);
    expect("blocked" in out && out.blocked).toContain("Carbon worktree");
  });
});

describe("parseBehaviorResult", () => {
  it("parses an unverified verdict as absence of proof", () => {
    const out = parseBehaviorResult(
      '```json\n{"verdict":"unverified","screenshots":[],"notes":"needs a posted invoice, could not create one"}\n```'
    );
    expect(out.passed).toBe(false);
    expect(out.unverified).toBe("needs a posted invoice, could not create one");
  });

  it("tolerates the legacy passed-boolean shape", () => {
    expect(
      parseBehaviorResult(
        '```json\n{"passed":true,"screenshots":["/a/01.png"],"notes":"saw it"}\n```'
      )
    ).toEqual({ passed: true, screenshots: ["/a/01.png"], notes: "saw it" });
    const failed = parseBehaviorResult('```json\n{"passed":false}\n```');
    expect(failed.passed).toBe(false);
    expect(failed.unverified).toBeUndefined();
  });

  it("treats a missing verdict as unverified, never disproof", () => {
    const out = parseBehaviorResult("no json here at all");
    expect(out.passed).toBe(false);
    expect(out.unverified).toContain("no JSON verdict");
  });
});

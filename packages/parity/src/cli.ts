#!/usr/bin/env -S oxnode
// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import pg from "pg";
import { compare, formatReport } from "./diff.ts";
import { DEFAULT_OPTIONS, type Options } from "./normalize.ts";
import { record } from "./record.ts";
import { replay } from "./replay.ts";
import type { Accepted, Exchange, Hooks } from "./types.ts";

const USAGE = `parity: show a replacement behaves as the original did.

  parity record --upstream <url> --port <n> --out <corpus.jsonl>
                [--include <regex>] [--prefix <id prefix>] [--keep-secrets]
      A proxy: point clients at it, and every exchange is appended to the corpus.

  parity replay --corpus <corpus.jsonl> --target <url> --out <run.jsonl>
                [--header name=value]... [--hooks <module.ts>]
                [--db-url <url> --table <schema.table>...] [--settle <ms>]
      Sends each case in order and writes the responses and row changes.

  parity diff <reference.jsonl> <candidate.jsonl>
              [--hooks <module.ts>] [--ignore <path glob>]... [--unordered]
              [--accept <accepted.json>] [--report <report.md>]
      Compares two runs case by case; exits 1 on any difference not accepted.
`;

const readJsonl = (file: string): Exchange[] =>
  readFileSync(file, "utf8")
    .split("\n")
    .filter((line) => line.trim())
    .map((line) => JSON.parse(line) as Exchange);

async function loadHooks(file: string | undefined): Promise<Hooks> {
  if (!file) return {};
  const mod = await import(pathToFileURL(path.resolve(file)).href);
  return (mod.default ?? mod) as Hooks;
}

const [command, ...rest] = process.argv.slice(2).filter((arg) => arg !== "--");
const { values, positionals } = parseArgs({
  args: rest,
  allowPositionals: true,
  options: {
    upstream: { type: "string" },
    port: { type: "string" },
    out: { type: "string" },
    include: { type: "string" },
    prefix: { type: "string" },
    "keep-secrets": { type: "boolean" },
    corpus: { type: "string" },
    target: { type: "string" },
    header: { type: "string", multiple: true },
    hooks: { type: "string" },
    "db-url": { type: "string" },
    table: { type: "string", multiple: true },
    settle: { type: "string" },
    ignore: { type: "string", multiple: true },
    unordered: { type: "boolean" },
    accept: { type: "string" },
    report: { type: "string" }
  }
});

function required(name: keyof typeof values): string {
  const value = values[name];
  if (typeof value !== "string") {
    console.error(`--${name} is required.\n\n${USAGE}`);
    process.exit(2);
  }
  return value;
}

switch (command) {
  case "record": {
    const server = await record({
      upstream: required("upstream"),
      port: Number(required("port")),
      out: required("out"),
      include: values.include ? new RegExp(values.include) : undefined,
      prefix: values.prefix,
      keepSecrets: values["keep-secrets"]
    });
    console.log(
      `Recording ${values.upstream} on :${values.port} to ${values.out}; Ctrl+C to stop.`
    );
    process.once("SIGINT", () => server.close(() => process.exit(0)));
    break;
  }

  case "replay": {
    const out = required("out");
    const headers = Object.fromEntries(
      (values.header ?? []).map((h) => {
        const i = h.indexOf("=");
        return [h.slice(0, i).toLowerCase(), h.slice(i + 1)];
      })
    );
    const db = values["db-url"]
      ? new pg.Client({ connectionString: values["db-url"] })
      : undefined;
    await db?.connect();
    writeFileSync(out, "");
    let n = 0;
    try {
      for await (const result of replay(readJsonl(required("corpus")), {
        target: required("target"),
        headers,
        hooks: await loadHooks(values.hooks),
        db,
        tables: values.table,
        settleMs: values.settle ? Number(values.settle) : undefined
      })) {
        appendFileSync(out, `${JSON.stringify(result)}\n`);
        n++;
      }
    } finally {
      await db?.end();
    }
    console.log(`Replayed ${n} cases to ${out}.`);
    break;
  }

  case "diff": {
    const [a, b] = positionals;
    if (!a || !b) {
      console.error(USAGE);
      process.exit(2);
    }
    const hooks = await loadHooks(values.hooks);
    const options: Options = {
      ignore: [...(hooks.ignore ?? []), ...(values.ignore ?? [])],
      compareHeaders: hooks.compareHeaders ?? DEFAULT_OPTIONS.compareHeaders,
      idKey: hooks.idKey ?? DEFAULT_OPTIONS.idKey,
      unorderedArrays: values.unordered ?? hooks.unorderedArrays ?? false
    };
    const accepted = values.accept
      ? (JSON.parse(readFileSync(values.accept, "utf8")) as Accepted[])
      : [];
    const report = compare(readJsonl(a), readJsonl(b), options, accepted);
    const text = formatReport(report);
    if (values.report) writeFileSync(values.report, text);
    console.log(values.report ? text.split("\n")[2] : text);
    process.exit(report.failed.length > 0 ? 1 : 0);
  }

  default:
    console.log(USAGE);
    process.exit(command ? 2 : 0);
}

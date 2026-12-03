// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { defineCheck, eachFile, type Violation } from "../../check";
import { loadDbTableColumnTypes } from "../../sources/db-columns";
import { typescript } from "../../sources/inputs";
import { lifecycleColumns, machineName } from "../../sources/lifecycle-columns";
import { readRowWrites, regionOf } from "../../sources/row-writes";
import { lineOf } from "../../sources/text";

// A write that sets a lifecycle status asks that column's machine
// (`packages/database/src/lifecycle/<table>.ts`) which moves are allowed.
//
// The shipped bug: each write site carried its own list of from-states, and
// the lists drifted. The sales order's derived status was copied into four
// places, each overwriting Closed and Cancelled. A generic "set any status"
// operation let an MCP caller move a row anywhere.
//
// A write passes when
//  - its predicate calls the machine: `.in("status", salesOrderStatus.from(to))`
//    or `.where("status", "in", salesOrderStatus.from(to))`, or
//  - it is an `updateRowsById` handed the machine as its last argument, or
//  - the function it is in calls `<machine>.from(` or `<machine>.can(`: the
//    from-states were computed into a local first, or the function locked the
//    row and asked `can(current, to)` before writing.
// The machine is found by name only (`<table><Column>`), so an import under
// another name is not seen. The check cannot see that the value written is
// the `to` the machine was asked about.
//
// `status-write-guarded` checks that the write is guarded at all; this check
// checks the guard comes from the machine.
//
// The accounting providers' `upsertLocal` functions mirror a status the remote
// system already decided, so they are baselined.
export const statusWriteThroughMachine = defineCheck({
  id: "status-write-through-machine",
  description:
    "A write that sets a lifecycle status column asks the column's machine: its predicate is `<machine>.from(to)`, or its function calls `<machine>.can(…)`.",
  provenance: {
    deprecates:
      "a hand-written list of from-states at each status write (the sales order's derived status copied into four places, the set-any-status operations)",
    replacedBy:
      "one `defineMachine` per lifecycle column in `@carbon/database/lifecycle`, asked at every write",
    guards: {
      rule: ".claude/rules/lifecycle.md",
      reason:
        "A hand-written from-list at each write drifts from the others, so one path moves a row out of a state every other path treats as final"
    }
  },
  reads: { files: typescript, columnTypes: loadDbTableColumnTypes },
  rule() {
    return ({ files, columnTypes }) => {
      const columns = lifecycleColumns(columnTypes);
      return eachFile(files, (file, contents) => {
        const { text, regions, writes } = readRowWrites(contents);
        const violations: Violation[] = [];
        const seen = new Set<string>();
        for (const write of writes) {
          const lifecycle = columns.get(write.table);
          if (!lifecycle) continue;
          const region = regionOf(regions, write.index);
          const body = region ? text.slice(region.start, region.end) : "";
          for (const field of write.fields) {
            if (!lifecycle.has(field.name)) continue;
            const machine = machineName(write.table, field.name);
            if (write.guards.includes(`${machine}.from(`)) continue;
            // `updateRowsById(db, table, companyId, rows, machine)` asks it per row.
            if (write.guards.trim() === machine) continue;
            if (new RegExp(`\\b${machine}\\.(?:from|can)\\(`).test(body)) {
              continue;
            }
            const fn = region?.name ?? "<top level>";
            const key = `${fn}: ${write.table}.${field.name}`;
            if (seen.has(key)) continue;
            seen.add(key);
            violations.push({
              file,
              line: lineOf(text, field.index),
              snippet: key,
              message: `This write sets ${write.table}.${field.name} without asking its machine. Guard it with \`.in("${field.name}", ${machine}.from(to))\` (Kysely: \`.where("${field.name}", "in", ${machine}.from(to))\`), and when no row changed return \`${machine}.refusal(current, to)\`. Import \`${machine}\` from "@carbon/database/lifecycle"; a move the machine refuses is added to its \`moves\` in the same change.`
            });
          }
        }
        return violations;
      });
    };
  }
});

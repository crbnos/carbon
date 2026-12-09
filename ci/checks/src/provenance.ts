// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

/**
 * Does a conformance check prove itself on the bug it exists for? A check
 * declares the commit(s) of the past fix it encodes (`provenance.incidents`),
 * and its test file replays each one: a case that names the sha and expects a
 * finding (the parent revision's code). A check whose test never fails on the
 * real bug proves only that it parses its own fixtures.
 *
 * Pure: the caller reads the files. `provenance.test.ts` runs it over every
 * check `run.ts` registers.
 */

import type { Provenance } from "./check";
import { matchBracket } from "./sources/row-writes";

/** A commit sha as the tests cite it: 10–40 hex characters, letters and digits. */
const SHA = /\b(?=[0-9a-f]*[a-f])(?=[0-9a-f]*[0-9])[0-9a-f]{10,40}\b/g;

/** The distinct shas a test file cites, in order of first mention. */
export function citedShas(testSource: string): string[] {
  return [...new Set(testSource.match(SHA) ?? [])];
}

/** The text of every `it(…)` / `test(…)` call in a test file: title and body. */
export function testCases(testSource: string): string[] {
  const cases: string[] = [];
  for (const m of testSource.matchAll(
    /(?<![\w$.])(?:it|test)(?:\.(?:each|only|concurrent)(?:\([^)]*\))?)?\s*\(/g
  )) {
    const open = (m.index ?? 0) + m[0].length - 1;
    cases.push(testSource.slice(open, matchBracket(testSource, open) + 1));
  }
  return cases;
}

/**
 * Whether a case expects the check to find something: an assertion left once
 * the "found nothing" forms (`toEqual([])`, `toHaveLength(0)`) are removed.
 */
export function expectsFinding(testCase: string): boolean {
  const rest = testCase.replace(
    /(?<!\.not)\.(?:toEqual|toStrictEqual)\(\s*\[\s*\]\s*\)|(?<!\.not)\.toHaveLength\(\s*0\s*\)/g,
    ""
  );
  return /\bexpect\s*\([\s\S]*?\)\s*(?:\.not)?\.to[A-Z]\w*\(/.test(rest);
}

export type ProvenanceInput = {
  id: string;
  /** The check's provenance, or null when the module exports none. */
  provenance: Provenance | null;
  /** The test file of the check's module, or null when it has none. */
  testSource: string | null;
  /** That file's name, for the messages. Default `<id>.test.ts`. */
  testFile?: string;
  /**
   * The fixes the other checks of the module declare. They share the test
   * file, so a sha one of them declares is not this check's to account for.
   */
  siblingIncidents?: string[];
  /** On the list of checks written before provenance was required. */
  unproven: boolean;
  /** Whether the file `provenance.guards.rule` names is in the repository. */
  guardsRuleExists?: boolean;
};

/** What is missing for the check to prove itself; empty when it does. */
export function provenanceProblems(input: ProvenanceInput): string[] {
  const { id, provenance, testSource, unproven } = input;
  const guards = provenance?.guards;
  const testFile = input.testFile ?? `${id}.test.ts`;
  const siblings = input.siblingIncidents ?? [];
  const incidents = provenance?.incidents ?? [];
  const cited = (testSource ? citedShas(testSource) : []).filter(
    (sha) => !siblings.includes(sha)
  );

  if (unproven) {
    if (guards) {
      return [
        `${id} is on UNPROVEN_CHECKS but its provenance names a guarded rule (${guards.rule}): remove ${id} from the list`
      ];
    }
    if (incidents.length > 0 || cited.length > 0) {
      return [
        `${id} is on UNPROVEN_CHECKS but its provenance or test names a fix (${[...new Set([...incidents, ...cited])].join(", ")}): declare it in provenance.incidents and remove ${id} from the list`
      ];
    }
    return [];
  }

  if (guards) {
    if (incidents.length > 0) {
      return [
        `${id} declares both provenance.incidents and provenance.guards: a check encodes a past fix or guards a written rule, not both`
      ];
    }
    return guardsProblems(
      id,
      guards.rule,
      guards.rule === undefined || input.guardsRuleExists === true,
      testSource,
      testFile
    );
  }

  if (incidents.length === 0) {
    return [
      `${id} declares no provenance.incidents: name the commit of the past fix it encodes, and replay its parent revision in ${testFile}. A check that protects a written rule before anyone broke it declares provenance.guards instead (a new check cannot join UNPROVEN_CHECKS)`
    ];
  }
  if (testSource === null) {
    return [`${id} has no ${testFile} to replay ${incidents.join(", ")}`];
  }

  const problems: string[] = [];
  const cases = testCases(testSource);
  for (const sha of incidents) {
    if (!/^[0-9a-f]{10,40}$/.test(sha)) {
      problems.push(
        `${id}: incident "${sha}" is not a commit sha (10–40 lowercase hex)`
      );
      continue;
    }
    if (!testSource.includes(sha)) {
      problems.push(
        `${id}: ${testFile} never names ${sha}, the fix provenance.incidents declares`
      );
      continue;
    }
    const replays = cases.some(
      (c) => c.toLowerCase().includes(sha) && expectsFinding(c)
    );
    if (!replays) {
      problems.push(
        `${id}: no case in ${testFile} names ${sha} and expects a finding — replay the code from before ${sha} (git show ${sha}^:<file>) and assert the check flags it`
      );
    }
  }
  for (const sha of cited) {
    if (!incidents.includes(sha)) {
      problems.push(
        `${id}: ${testFile} replays ${sha}, which provenance.incidents does not declare — add the fix to incidents`
      );
    }
  }
  return problems;
}

/**
 * A check that guards a written rule has no past fix to replay, so it proves
 * itself on the shape the rule forbids: a case that names the check's id, so a
 * shared test file's other checks do not count, and expects a finding.
 */
function guardsProblems(
  id: string,
  rule: string | undefined,
  ruleExists: boolean,
  testSource: string | null,
  testFile: string
): string[] {
  const problems: string[] = [];
  if (!ruleExists) {
    problems.push(
      `${id}: provenance.guards.rule names ${rule}, which is not a file in the repository`
    );
  }
  if (testSource === null) {
    problems.push(
      `${id} has no ${testFile} to show that it flags what ${rule ?? "it"} forbids`
    );
  } else if (
    !testCases(testSource).some((c) => namesCheck(c, id) && expectsFinding(c))
  ) {
    problems.push(
      `${id}: no case in ${testFile} names ${id} and expects a finding — show that it flags code shaped as the app would write what ${rule ?? "it"} forbids`
    );
  }
  return problems;
}

/** Whether a test case names the check's id as a whole token, not inside a word. */
function namesCheck(testCase: string, id: string): boolean {
  const escaped = id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?<![\\w-])${escaped}(?![\\w-])`).test(testCase);
}

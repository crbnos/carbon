// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { matchesTemplate } from "./tests";

/**
 * The passing tests a new test is judged against: every test that was already
 * there, and the new tests (`added`, by file) that have earned their place.
 * Judged so, the tests the check fails can all be deleted at once: what each
 * catches stays caught by tests that stay.
 */
export function judgedAgainst(
  passing: string[],
  added: Map<string, { name: string; each: boolean }[]>,
  earned: Set<string>
): string[] {
  return passing.filter((id) => {
    const [file, ...rest] = id.split(" :: ");
    const name = rest.join(" :: ");
    const test = (added.get(file as string) ?? []).find((t) =>
      matchesTemplate(t.name, name, t.each)
    );
    return test === undefined || earned.has(`${file} :: ${test.name}`);
  });
}

/** What the search found about one new test. */
export type Verdict =
  | "earns"
  | "redundant"
  | "kills-nothing"
  | "undecided"
  | "untried";

/**
 * How the search reaches the tests, for one mutant at a time. A null answer
 * means the run gave none in time (a mutant that loops forever, the budget).
 */
export type Probe<M> = {
  /** Seconds the budget has left. */
  timeLeft(): number;
  /** Whether the new test, run alone, fails (or does not load) under `mutant`. */
  alone(mutant: M): Promise<boolean | null>;
  /**
   * The tests it is judged against that fail under `mutant`. With `only`, run
   * just those again.
   */
  others(mutant: M, only?: Set<string>): Promise<Set<string> | null>;
};

/**
 * Tries `mutants` in order until one is caught by the new test and by no
 * other: then it earns its place. A test the search never sees catch a
 * mutant alone fails, as does one whose every catch another test repeats.
 * Another test counts only if it fails again on a second run, so a flaky or
 * slow test does not make the new one look redundant. A run with no answer
 * leaves the test undecided rather than failed.
 */
export async function judgeTest<M>(
  mutants: Iterable<M>,
  probe: Probe<M>
): Promise<Verdict> {
  let verdict: Verdict = "kills-nothing";
  let tried = false;
  let skipped = false;
  for (const mutant of mutants) {
    if (probe.timeLeft() <= 0) return "undecided";
    tried = true;
    const caught = await probe.alone(mutant);
    if (caught === null) skipped = true;
    if (!caught) continue;
    verdict = "redundant";
    const failing = await probe.others(mutant);
    if (failing === null) {
      skipped = true;
      continue;
    }
    const again =
      failing.size > 0 ? await probe.others(mutant, failing) : failing;
    if (again === null) {
      skipped = true;
      continue;
    }
    if ([...failing].every((id) => !again.has(id))) return "earns";
  }
  if (!tried) return "untried";
  return skipped ? "undecided" : verdict;
}

// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { WebApp } from "@e2e-dev/web";
import type { Ui } from "./ui.ts";

/** What a record's functions get: `app` opens a page, `ui` uses what is on it. */
export interface RecordContext {
  app: WebApp;
  ui: Ui;
}

type Functions = Record<string, (...args: never[]) => Promise<unknown>>;

interface RecordDefinition<Made, Actions extends Functions> {
  /** The record's name in failures: "part.setCost: …". */
  name: string;
  /** What a user can do to one, and see about it, in the app. */
  actions(record: Made, context: RecordContext): Actions;
}

interface Creatable<Input extends unknown[], Made> {
  /** Makes one and returns what identifies it. `input` is what the test says
   *  about it: the rest of the form is made up. */
  create(context: RecordContext, ...input: Input): Promise<Made>;
}

/**
 * A name no other test or run uses, for a record a test makes:
 * `unique(faker.company.name())`. faker's own values repeat.
 */
export function unique(prefix: string) {
  return `${prefix} ${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
}

/**
 * Declares one kind of record, in its own file: `export const part = defineRecord({ … })`.
 * One that only another record makes (a shipment, from its order) has no `create`.
 */
export function defineRecord<
  Input extends unknown[],
  Made,
  Actions extends Functions
>(
  definition: RecordDefinition<Made, Actions> & Creatable<Input, Made>
): typeof definition;
export function defineRecord<Made, Actions extends Functions>(
  definition: RecordDefinition<Made, Actions>
): typeof definition;
export function defineRecord(definition: unknown) {
  return definition;
}

/** One record, ready to use. An action that makes another record returns it
 *  so: `bindRecord(shipment, { id }, context)`. */
export function bindRecord<Made, Actions extends Functions>(
  definition: RecordDefinition<Made, Actions>,
  made: Made,
  context: RecordContext
): Made & Actions {
  return {
    ...made,
    ...allNamed(definition.name, definition.actions(made, context))
  };
}

/** What a test starts from: `carbon.part.create(…)`. */
export function bindCreate<
  Input extends unknown[],
  Made,
  Actions extends Functions
>(
  definition: RecordDefinition<Made, Actions> & Creatable<Input, Made>,
  context: RecordContext
) {
  const create = named(`${definition.name}.create`, (...input: Input) =>
    definition.create(context, ...input)
  );
  return {
    create: async (...input: Input) =>
      bindRecord(definition, await create(...input), context)
  };
}

/** Puts "<record>.<function>: " in front of a failure, so it says where it came from. */
function named<Args extends unknown[], Result>(
  name: string,
  fn: (...args: Args) => Promise<Result>
) {
  return async (...args: Args) => {
    try {
      return await fn(...args);
    } catch (error) {
      if (error instanceof Error) error.message = `${name}: ${error.message}`;
      throw error;
    }
  };
}

function allNamed<T extends Functions>(record: string, functions: T): T {
  const wrapped: Functions = {};
  for (const [key, fn] of Object.entries(functions)) {
    wrapped[key] = named(`${record}.${key}`, fn);
  }
  return wrapped as T;
}

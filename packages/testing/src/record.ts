// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { WebApp } from "@e2e-dev/web";
import type { Company, Db } from "./db.ts";
import type { MesApp } from "./mes.ts";
import type { Ui } from "./ui.ts";

/**
 * What a record's functions get. Actions and `create` drive the ERP through
 * `app`, the MES through `mes`, and whichever is open through `ui`; questions
 * read `db`. Only `create` reads `db` to learn the id
 * of what it made.
 */
export interface RecordContext {
  app: WebApp;
  mes: MesApp;
  ui: Ui;
  db: Db;
  company: Company;
}

type Functions = Record<string, (...args: never[]) => Promise<unknown>>;

export interface RecordDefinition<
  Input extends unknown[],
  Made extends { id: string },
  Actions extends Functions,
  Questions extends Functions
> {
  /** The record's name in failures: "part.setCost: …". */
  name: string;
  /** Makes one through the app and returns what identifies it. `input` is what
   *  the test says about it: the rest of the form is made up. */
  create(context: RecordContext, ...input: Input): Promise<Made>;
  /** What a user can do to one, through the app. */
  actions(record: Made, context: RecordContext): Actions;
  /** What is true about one, read from the database. */
  questions(record: Made, context: RecordContext): Questions;
}

/**
 * A name no other test or run uses, for a record a test makes:
 * `unique(faker.company.name())`. faker's own values repeat.
 */
export function unique(prefix: string) {
  return `${prefix} ${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
}

/** Declares one kind of record, in its own file: `export const part = defineRecord({ … })`. */
export function defineRecord<
  Input extends unknown[],
  Made extends { id: string },
  Actions extends Functions,
  Questions extends Functions
>(definition: RecordDefinition<Input, Made, Actions, Questions>) {
  return definition;
}

/** A record in a test: what identifies it, plus its actions and questions. */
export type Bound<Made, Actions, Questions> = Made & Actions & Questions;

/** A record kind in a test: `carbon.part.create(…)` and `carbon.part.find(…)`. */
export interface BoundKind<
  Input extends unknown[],
  Made extends { id: string },
  Actions,
  Questions
> {
  create(...input: Input): Promise<Bound<Made, Actions, Questions>>;
  /** Wraps a record made earlier, such as in another test's setup. */
  find(made: Made): Bound<Made, Actions, Questions>;
}

export function bindRecord<
  Input extends unknown[],
  Made extends { id: string },
  Actions extends Functions,
  Questions extends Functions
>(
  definition: RecordDefinition<Input, Made, Actions, Questions>,
  context: RecordContext
): BoundKind<Input, Made, Actions, Questions> {
  const find = (made: Made) => ({
    ...made,
    ...named(definition.name, definition.actions(made, context)),
    ...named(definition.name, definition.questions(made, context))
  });
  return {
    async create(...input) {
      const made = await named(definition.name, {
        create: () => definition.create(context, ...input)
      }).create();
      return find(made);
    },
    find
  };
}

/** Puts "<record>.<function>: " in front of any failure, so it says where it came from. */
function named<T extends Functions>(record: string, functions: T): T {
  const wrapped: Functions = {};
  for (const [key, fn] of Object.entries(functions)) {
    wrapped[key] = async (...args: never[]) => {
      try {
        return await fn(...args);
      } catch (error) {
        if (error instanceof Error)
          error.message = `${record}.${key}: ${error.message}`;
        throw error;
      }
    };
  }
  return wrapped as T;
}

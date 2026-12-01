// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { z } from "zod";
import type { ScopeKey } from "./registry.ts";

/** What a test can put in a field. A picker takes what it lists, such as a
 *  process's name, whatever id the form then posts. */
export type FieldValue = string | number | boolean;

/** Values by field; one given as undefined is left as it is. */
export type Filled = Record<string, FieldValue | undefined>;

/** The fields of a validator that a test can fill, and what each takes. */
type Fillable<Output> = {
  [
    Field in keyof Output as Extract<Output[Field], FieldValue> extends never
      ? never
      : Field
  ]?: Extract<Output[Field], FieldValue>;
};

/** A form of the app: the fields it has, and what it is found in. */
export interface Form<Values extends Filled> {
  /** The dialog or form that holds it; a page's only form needs none. */
  readonly within?: ScopeKey;
  /** For the type checker alone: what the form takes. */
  readonly values?: Values;
}

/** What a form takes: `FormValues<typeof newPart>`. */
export type FormValues<F> = F extends Form<infer Values> ? Values : never;

/**
 * A form, declared once from the validator the app gives it:
 *
 *   const complete = form<typeof jobCompleteValidator>("job.completeDialog");
 *
 * Its fields and values are the validator's, so a field the form loses, or a
 * value it no longer takes, stops the tests compiling.
 */
export const form = <Validator extends z.ZodType>(
  within?: ScopeKey
): Form<Fillable<z.infer<Validator>>> => ({ within });

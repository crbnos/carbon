// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { z } from "zod";
import type { TestIdName } from "./registry.ts";

/** What a test can put in a field. A picker takes what it lists, such as a
 *  process's name, whatever id the form then posts. */
export type FieldValue = string | number | boolean;

/** For a picker: one of those it lists, whichever faker chooses. */
export const any = Symbol("any of the picker's own");

/** Values by field; one given as undefined is left as it is. */
export type FieldValues = Record<string, FieldValue | undefined>;

/** What a field can hold of `Value`: no null, undefined, file, list or object. A
 *  value of unknown type is any of them. */
type Fillable<Value> = unknown extends Value
  ? FieldValue
  : Extract<Value, FieldValue>;

/** A key of an object, or of any branch of a union of them, and its value. */
type KeyOf<Shape> = Shape extends unknown ? keyof Shape & string : never;
type ValueOf<Shape, Key> = Shape extends unknown
  ? Key extends keyof Shape
    ? Shape[Key]
    : never
  : never;

type FillableFields<Shape> = {
  [
    Key in KeyOf<Shape> as [Fillable<ValueOf<Shape, Key>>] extends [never]
      ? never
      : Key
  ]?: Fillable<ValueOf<Shape, Key>>;
};

/**
 * What a test gives a form, from the validator the app gives it:
 *
 *   type PartInput = TestFormInput<typeof partValidator>;
 *
 * A field takes what the validator makes of it, whatever the form posts:
 * `zfd.numeric` is a number, `zfd.checkbox` a boolean. Each is optional. One a
 * test cannot fill is not there: a file, a list, or the JSON a page posts in a
 * hidden field. A field the form loses, or a value it no longer takes, stops
 * the tests compiling.
 */
export type TestFormInput<Validator extends z.ZodType> = FillableFields<
  z.output<Validator>
>;

/** A form of the app: its name in the list of test ids, and what it takes. */
export interface Form<Input extends FieldValues> {
  readonly name: TestIdName<"form">;
  /** For the type checker alone. */
  readonly input?: Input;
}

/** A form, declared once: `form<PartInput>("part")`. */
export const form = <Input extends FieldValues>(
  name: TestIdName<"form">
): Form<Input> => ({ name });

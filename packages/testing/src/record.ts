// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { App, Ui } from "./ui.ts";

/** What a record's functions get: `app` opens a page, `ui` uses what is on it. */
export interface RecordContext {
  app: App;
  ui: Ui;
}

type Check = (...args: never[]) => Promise<unknown>;
type Checks = Record<string, Check>;

/**
 * One kind of record, in its own file, as a class: an instance is one record.
 * `made` is what identifies it, as its `create` returned it or another record
 * found it; its public methods are what a user does to it, and `assert`, when
 * it has one, what its pages must show: `await job.release()`,
 * `await job.assert.hasStatus("Released")`.
 *
 * ```ts
 * async function create({ app, ui }: RecordContext, input: Input) { … return { id }; }
 * export class Job extends TestRecord<Made<typeof create>> {
 *   static readonly recordName = "job";
 *   static readonly create = create;
 *   async release() { await this.app.goto(this.page); … }
 *   readonly assert = { hasStatus: async (status: string) => { … } };
 * }
 * ```
 *
 * A record that only another one makes (a shipment, from its order) has no
 * `create`; that one hands it on with `bindRecord(Shipment, { id }, this.context)`.
 */
export abstract class TestRecord<
  Made extends object,
  Context extends RecordContext = RecordContext
> {
  constructor(
    protected readonly made: Made,
    protected readonly context: Context
  ) {}

  protected get app(): App {
    return this.context.app;
  }

  protected get ui(): Ui {
    return this.context.ui;
  }
}

/** What a record's `create` returns: `TestRecord<Made<typeof create>>`. */
export type Made<Create extends (...args: never[]) => Promise<object>> =
  Awaited<ReturnType<Create>>;

/** A record class: its name in failures ("part.setCost: …") and how one is made from what identifies it. */
interface RecordClass<M extends object, C extends RecordContext, R> {
  readonly recordName: string;
  new (made: M, context: C): R;
}

/** One with a `create`: what a test starts from. `input` is what the test
 *  says about it; the rest of the form is made up. */
interface CreatableClass<
  Input extends unknown[],
  M extends object,
  C extends RecordContext,
  R
> extends RecordClass<M, C, R> {
  create(context: C, ...input: Input): Promise<M>;
}

/** What a test holds of a record: what identifies it, its actions and its
 *  `assert`, and nothing of how it is built. */
export type Bound<M, R> = M & {
  [
    Key in keyof R as R[Key] extends (...args: never[]) => unknown
      ? Key
      : Key extends "assert"
        ? Key
        : never
  ]: R[Key];
};

/**
 * A name no other test or run uses, for a record a test makes:
 * `unique(faker.company.name())`. faker's own values repeat.
 */
export function unique(prefix: string) {
  return `${prefix} ${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
}

/** One record, ready to use. An action that makes another record returns it
 *  so: `bindRecord(Shipment, { id }, this.context)`. */
export function bindRecord<M extends object, C extends RecordContext, R>(
  kind: RecordClass<M, C, R>,
  made: M,
  context: C
): Bound<M, R> {
  const record = new kind(made, context) as R & { assert?: Checks };
  const bound: Record<string, unknown> = {};
  Object.assign(bound, made);
  for (const key of actionsOf(record)) {
    const action = (record as Record<string, unknown>)[key] as Check;
    bound[key] = named(`${kind.recordName}.${key}`, action.bind(record));
  }
  const checks: Checks = {};
  for (const [key, check] of Object.entries(record.assert ?? {})) {
    checks[key] = named(`${kind.recordName}.assert.${key}`, check);
  }
  bound.assert = checks;
  return bound as Bound<M, R>;
}

/** What a test starts from: `carbon.part.create(…)`. */
export function bindCreate<
  Input extends unknown[],
  M extends object,
  C extends RecordContext,
  R
>(kind: CreatableClass<Input, M, C, R>, context: C) {
  const create = named(`${kind.recordName}.create`, (...input: Input) =>
    kind.create(context, ...input)
  );
  return {
    create: async (...input: Input) =>
      bindRecord(kind, await create(...input), context)
  };
}

/** The methods a record class adds over `TestRecord`: its actions. Private
 *  ones come along too, unseen by the test's types. */
function actionsOf(record: object): string[] {
  const names = new Set<string>();
  for (
    let proto = Object.getPrototypeOf(record);
    proto && proto !== TestRecord.prototype;
    proto = Object.getPrototypeOf(proto)
  ) {
    for (const key of Object.getOwnPropertyNames(proto)) {
      const descriptor = Object.getOwnPropertyDescriptor(proto, key);
      if (key !== "constructor" && typeof descriptor?.value === "function")
        names.add(key);
    }
  }
  return [...names];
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

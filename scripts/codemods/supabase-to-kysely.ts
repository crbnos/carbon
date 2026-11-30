// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Rewrites Supabase table and function calls as Kysely queries:
//
//   pnpm exec tsx scripts/codemods/supabase-to-kysely.ts <file or glob>…
//
// A call it cannot rewrite exactly is left as it is and listed with the
// reason. Running it again does nothing more, so a branch catches up by
// running it on its own files. Deleted when no server code calls Supabase's
// tables.

import { globSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  type CallExpression,
  type Expression,
  Node,
  Project,
  type SourceFile,
  SyntaxKind,
  type VariableDeclaration
} from "ts-morph";
import { type Schema, readSchema, type Relation } from "./schema";

type Step = { name: string; args: Expression[]; node: CallExpression };
type Chain = { root: Expression; steps: Step[]; whole: Node };

class Skip extends Error {}

const schema: Schema = readSchema(
  readFileSync(
    join(process.cwd(), "packages/database/src/types.ts"),
    "utf8"
  )
);

const HELPERS = new Set<string>();
const EMBEDS = new Set<string>();
const KYSELY = new Set<string>();
const LISTS = new Set<string>();

/** The values of a chain's string literals, or a skip. */
function literal(node: Expression | undefined, what: string): string {
  if (
    node &&
    (Node.isStringLiteral(node) || Node.isNoSubstitutionTemplateLiteral(node))
  ) {
    return node.getLiteralText();
  }
  throw new Skip(`${what} is computed`);
}

function chainAt(call: CallExpression): Chain | null {
  const access = call.getExpression();
  if (!Node.isPropertyAccessExpression(access)) return null;
  const name = access.getName();
  if (name !== "from" && name !== "rpc") return null;
  const root = access.getExpression();
  if (!isClient(root)) return null;
  const steps: Step[] = [
    { name, args: call.getArguments() as Expression[], node: call }
  ];
  let whole: Node = call;
  for (;;) {
    const parent = whole.getParent();
    if (
      !parent ||
      !Node.isPropertyAccessExpression(parent) ||
      parent.getExpression() !== whole
    ) {
      break;
    }
    const next = parent.getParent();
    if (!next || !Node.isCallExpression(next) || next.getExpression() !== parent)
      break;
    if (parent.getName() === "then") break;
    steps.push({
      name: parent.getName(),
      args: next.getArguments() as Expression[],
      node: next
    });
    whole = next;
  }
  return { root, steps, whole };
}

const CLIENT =
  /^(client|serviceRole|serviceClient|system|supabase|ctx\.client|args\.client|deps\.client|ctx\.as(Caller|System)\.supabase|getCarbonServiceRole\(\)|[a-zA-Z]*Client)$/;

function isClient(root: Expression): boolean {
  return CLIENT.test(root.getText().replace(/\s+/g, ""));
}

/** The Kysely database of a client. */
function database(root: Expression): string {
  const text = root.getText().replace(/\s+/g, "");
  if (text === "ctx.asCaller.supabase") return "ctx.asCaller.pg";
  HELPERS.add("databaseOf");
  return `databaseOf(${text})`;
}

const key = (column: string) => JSON.stringify(column);

// ---------------------------------------------------------------- selections

type Selected = { columns: string[]; star: boolean; embeds: string[] };

/** Splits at commas outside parentheses. */
function parts(list: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let from = 0;
  for (let i = 0; i < list.length; i++) {
    if (list[i] === "(") depth++;
    if (list[i] === ")") depth--;
    if (list[i] === "," && depth === 0) {
      out.push(list.slice(from, i));
      from = i + 1;
    }
  }
  out.push(list.slice(from));
  return out.map((part) => part.trim()).filter(Boolean);
}

function relationOf(name: string): Relation {
  const relation = schema.relations.get(name);
  if (!relation) throw new Skip(`no table or view is named ${name}`);
  return relation;
}

function selection(
  list: string,
  table: string,
  as: string,
  ancestors: string[]
): Selected {
  const out: Selected = { columns: [], star: false, embeds: [] };
  const relation = relationOf(table);
  for (const part of parts(list)) {
    if (part === "*") {
      out.star = true;
      continue;
    }
    if (part.includes("(")) {
      out.embeds.push(...embed(part, table, as, ancestors));
      continue;
    }
    const found = /^(?:(\w+)\s*:\s*)?(\w+)$/.exec(part);
    if (!found) throw new Skip(`select "${part}"`);
    const [, alias, column] = found;
    if (!relation.columns.has(column!)) {
      throw new Skip(`select "${part}": ${table} has no such column`);
    }
    const ref = ancestors.length > 0 ? `${as}.${column}` : column!;
    out.columns.push(alias && alias !== column ? `${ref} as ${alias}` : ref);
  }
  return out;
}

/** Filters on an embedded table, by the embed's name. */
const EMBED_FILTERS = new Map<
  string,
  ((as: string, table: string) => string)[]
>();
/** What an `!inner` embed asks of its parent. */
const EXISTS: string[] = [];

type Join = { columns: [parent: string, child: string][]; many: boolean; nullable: boolean };

/** How `child` hangs off `parent`: by the parent's key, or by its own. */
function joinOf(parent: string, child: string, hint: string | undefined): Join {
  const found: Join[] = [];
  const owned = relationOf(parent).foreignKeys.filter(
    (fk) =>
      fk.to === child &&
      (!hint || fk.name === hint || fk.columns.includes(hint))
  );
  for (const fk of owned) {
    found.push({
      columns: fk.columns.map((column, i) => [column, fk.toColumns[i]!]),
      many: false,
      nullable: fk.columns.some((c) => relationOf(parent).nullable.has(c))
    });
  }
  const owning = relationOf(child).foreignKeys.filter(
    (fk) =>
      fk.to === parent &&
      (!hint || fk.name === hint || fk.columns.includes(hint))
  );
  for (const fk of owning) {
    found.push({
      columns: fk.toColumns.map((column, i) => [column, fk.columns[i]!]),
      many: !fk.oneToOne,
      nullable: true
    });
  }
  const distinct = new Map(found.map((j) => [JSON.stringify(j), j]));
  if (distinct.size !== 1) {
    throw new Skip(
      `${distinct.size === 0 ? "no" : "more than one"} relationship between ${parent} and ${child}`
    );
  }
  return [...distinct.values()][0]!;
}

function embed(
  part: string,
  parent: string,
  parentAs: string,
  ancestors: string[]
): string[] {
  const found =
    /^(\.\.\.)?(?:(\w+)\s*:\s*)?(\w+)((?:!\w+)*)\s*\(([\s\S]*)\)$/.exec(part);
  if (!found) throw new Skip(`embed "${part}"`);
  const [, spread, alias, name, hints, list] = found;
  const hint = hints!.split("!").filter(Boolean);
  const inner = hint.includes("inner");
  if (inner && ancestors.length > 0) throw new Skip(`embed "${part}" joins`);
  const named = hint.filter((h) => h !== "inner" && h !== "left");
  if (named.length > 1) throw new Skip(`embed "${part}"`);
  let child = name!;
  let by = named[0];
  if (!schema.relations.has(child)) {
    // `supplierId(…)`: named by the parent's column.
    const fks = relationOf(parent).foreignKeys.filter(
      (fk) =>
        fk.columns.length === 1 &&
        fk.columns[0] === child &&
        !schema.relations.get(fk.to)?.view
    );
    if (fks.length !== 1) throw new Skip(`embed "${part}"`);
    by = child;
    child = fks[0]!.to;
  }
  const join = joinOf(parent, child, by);
  const scope = [...ancestors, parentAs];
  let as = child;
  for (let n = 1; scope.includes(as) || as === parentAs; n++) as = `${child}${n}`;
  const from = as === child ? key(child) : key(`${child} as ${as}`);
  const refs = join.columns
    .map(([p, c]) => `.whereRef(${key(`${as}.${c}`)}, "=", ${key(`${parentAs}.${p}`)})`)
    .join("");
  const chosen = selection(list!, child, as, scope);
  const key1 = alias ?? name!;
  const conditions = (EMBED_FILTERS.get(key1) ?? []).map((build) => build(as, child)).join("");
  EMBED_FILTERS.delete(key1);
  if (inner) {
    EXISTS.push(
      `.where((eb) => eb.exists(eb.selectFrom(${from}).select(${key(`${as}.${join.columns[0]![1]}`)})${refs}${conditions}))`
    );
  } else if (conditions) throw new Skip(`filters on ${key1}`);
  if (spread) {
    if (join.many || chosen.star || chosen.embeds.length > 0) {
      throw new Skip(`embed "${part}"`);
    }
    return chosen.columns.map((column) => {
      const [ref, name] = column.split(" as ");
      const own = name ?? ref!.split(".").pop()!;
      return `eb.selectFrom(${from}).select(${key(ref!)})${refs}${conditions}.as(${key(own)})`;
    });
  }
  const helper = join.many ? "jsonArrayFrom" : "jsonObjectFrom";
  EMBEDS.add(helper);
  const query = `eb.selectFrom(${from})${selected(chosen, as)}${refs}${conditions}`;
  const notNull = !join.many && (inner || !join.nullable) ? ".$notNull()" : "";
  return [`${helper}(${query})${notNull}.as(${key(key1)})`];
}

function selected({ columns, star, embeds }: Selected, as: string): string {
  let out = "";
  if (star) out += embeds.length > 0 ? `.selectAll(${key(as)})` : ".selectAll()";
  if (columns.length === 1) out += `.select(${key(columns[0]!)})`;
  else if (columns.length > 0) {
    out += `.select([${columns.map(key).join(", ")}])`;
  }
  if (embeds.length === 1) out += `.select((eb) => ${embeds[0]})`;
  else if (embeds.length > 0) {
    out += `.select((eb) => [${embeds.join(", ")}])`;
  }
  return out;
}

function returning(list: string | undefined, table: string): string {
  if (list === undefined) return "";
  const chosen = selection(list || "*", table, table, []);
  if (chosen.embeds.length > 0) throw new Skip("a write returns an embed");
  if (chosen.star) return ".returningAll()";
  return chosen.columns.length === 1
    ? `.returning(${key(chosen.columns[0]!)})`
    : `.returning([${chosen.columns.map(key).join(", ")}])`;
}

// ------------------------------------------------------------------- filters

const COMPARE: Record<string, string> = {
  eq: "=",
  neq: "!=",
  gt: ">",
  gte: ">=",
  lt: "<",
  lte: "<=",
  like: "like",
  ilike: "ilike"
};

/** A filter or order step as Kysely, or null when it is neither. */
function filter(step: Step, table: string | null): string | null {
  const { name, args } = step;
  const first = args[0];
  if (
    first &&
    Node.isStringLiteral(first) &&
    /^\w+\.\w+$/.test(first.getLiteralText()) &&
    name !== "or" &&
    name !== "order"
  ) {
    const [embedded, column] = first.getLiteralText().split(".") as [string, string];
    const compared = COMPARE[name];
    const value = args[1]?.getText();
    const build = (as: string, child: string) => {
      if (!relationOf(child).columns.has(column)) {
        throw new Skip(`${child} has no column ${column}`);
      }
      const ref = key(`${as}.${column}`);
      if (compared) return `.where(${ref}, "${compared}", ${value})`;
      if (name === "in") {
        HELPERS.add("inList");
        return `.where(${ref}, "=", inList(${value}))`;
      }
      if (name === "is" && value === "null") return `.where(${ref}, "is", null)`;
      throw new Skip(`.${name}() on ${embedded}`);
    };
    EMBED_FILTERS.set(embedded, [...(EMBED_FILTERS.get(embedded) ?? []), build]);
    return "";
  }
  const column = () => {
    const name = literal(args[0], "a filter's column");
    const json = /^(\w+)\s*->>\s*(.+)$/.exec(name);
    if (json) {
      KYSELY.add("sql");
      return `sql<string>\`\${sql.ref(${key(json[1]!)})} ->> \${${key(json[2]!.trim())}}\``;
    }
    if (name.includes(".") || name.includes("->")) {
      throw new Skip(`filters on ${name}`);
    }
    if (table && !relationOf(table).columns.has(name)) {
      throw new Skip(`${table} has no column ${name}`);
    }
    return key(name);
  };
  const compare = COMPARE[name];
  if (compare) {
    return `.where(${column()}, "${compare}", ${args[1]!.getText()})`;
  }
  switch (name) {
    case "in": {
      HELPERS.add("inList");
      return `.where(${column()}, "=", inList(${args[1]!.getText()}))`;
    }
    case "is": {
      const value = args[1]!.getText();
      if (!["null", "true", "false"].includes(value)) {
        throw new Skip(`.is(…, ${value})`);
      }
      return `.where(${column()}, "is", ${value})`;
    }
    case "not": {
      const operator = literal(args[1], "not()'s operator");
      const value = args[2]!.getText();
      if (operator === "is" && ["null", "true", "false"].includes(value)) {
        return `.where(${column()}, "is not", ${value})`;
      }
      if (operator === "eq") return `.where(${column()}, "!=", ${value})`;
      throw new Skip(`.not(…, "${operator}")`);
    }
    case "or": {
      const call = args[0]!;
      if (args.length > 1 || !Node.isCallExpression(call) || call.getExpression().getText() !== "searchFilter") {
        throw new Skip(".or()");
      }
      LISTS.add("matches");
      return `.where(matches(${call.getArguments().map((a) => a.getText()).join(", ")}))`;
    }
    case "match": {
      const object = args[0]!;
      if (!Node.isObjectLiteralExpression(object)) throw new Skip("match()");
      return object
        .getProperties()
        .map((property) => {
          if (!Node.isPropertyAssignment(property)) throw new Skip("match()");
          return `.where(${key(property.getName())}, "=", ${property.getInitializerOrThrow().getText()})`;
        })
        .join("");
    }
    case "order": {
      const options = args[1];
      let direction = "asc";
      let nulls = "";
      if (options) {
        if (!Node.isObjectLiteralExpression(options)) {
          throw new Skip("order()'s options are computed");
        }
        for (const property of options.getProperties()) {
          if (!Node.isPropertyAssignment(property)) throw new Skip("order()");
          const value = property.getInitializerOrThrow().getText();
          if (property.getName() === "ascending" && /^(true|false)$/.test(value)) {
            direction = value === "true" ? "asc" : "desc";
          } else if (
            property.getName() === "nullsFirst" &&
            /^(true|false)$/.test(value)
          ) {
            nulls = value === "true" ? "nullsFirst" : "nullsLast";
          } else throw new Skip(`order()'s ${property.getName()}`);
        }
      }
      if (nulls) {
        return `.orderBy(${column()}, (order) => order.${direction}().${nulls}())`;
      }
      return direction === "asc"
        ? `.orderBy(${column()})`
        : `.orderBy(${column()}, "desc")`;
    }
    case "limit": {
      if (args.length > 1) throw new Skip("limit()'s options");
      return `.limit(${args[0]!.getText()})`;
    }
    case "range": {
      const [from, to] = args.map((arg) => arg.getText());
      return `.offset(${from}).limit(${to} - (${from}) + 1)`;
    }
  }
  return null;
}

// -------------------------------------------------------------------- chains

type Converted = {
  /** The query, without what reads it. */
  query: string;
  kind: "read" | "write";
  /** `single`, `maybeSingle`, or every row. */
  rows: "one" | "maybeOne" | "many";
  returns: boolean;
  limited: boolean;
  count: { how: string; head: boolean } | null;
};

function countOption(options: Expression | undefined): Converted["count"] {
  if (!options) return null;
  if (!Node.isObjectLiteralExpression(options)) {
    throw new Skip("the options are computed");
  }
  let how: string | null = null;
  let head = false;
  for (const property of options.getProperties()) {
    if (!Node.isPropertyAssignment(property)) throw new Skip("the options");
    const value = property.getInitializerOrThrow().getText();
    if (property.getName() === "count") how = value;
    else if (property.getName() === "head") head = value === "true";
    else if (property.getName() === "get") continue;
    else throw new Skip(`option ${property.getName()}`);
  }
  return how ? { how, head } : null;
}

function convert({ root, steps }: Chain): Converted {
  const [first, ...rest] = steps as [Step, ...Step[]];
  EMBED_FILTERS.clear();
  EXISTS.length = 0;
  const db = database(root);
  if (first.name === "rpc") return convertCall(db, first, rest);
  const table = literal(first.args[0], "the table");
  const relation = relationOf(table);
  const write = rest[0] && ["insert", "update", "delete", "upsert"].includes(rest[0].name) ? rest[0] : null;
  const out: Converted = {
    query: "",
    kind: write ? "write" : "read",
    rows: "many",
    returns: !write,
    limited: false,
    count: null
  };
  let head = "";
  let chosen: string | undefined;
  let tail = "";
  if (write && relation.view) throw new Skip(`${table} is a view`);
  if (write?.name === "insert") {
    if (write.args.length > 1) throw new Skip("insert()'s options");
    head = `${db}.insertInto(${key(table)}).values(${write.args[0]!.getText()})`;
  } else if (write?.name === "upsert") {
    const options = write.args[1];
    if (!options || !Node.isObjectLiteralExpression(options)) {
      throw new Skip("upsert() without onConflict");
    }
    const option = (name: string) =>
      options
        .getProperty(name)
        ?.asKind(SyntaxKind.PropertyAssignment)
        ?.getInitializer();
    const columns = literal(option("onConflict"), "upsert()'s onConflict")
      .split(",")
      .map((column) => key(column.trim()));
    const ignore = option("ignoreDuplicates")?.getText() === "true";
    HELPERS.add("upsert");
    head = `upsert(${db}, ${key(table)}, ${write.args[0]!.getText()}, [${columns.join(", ")}]${ignore ? ", { ignoreDuplicates: true }" : ""})`;
  } else if (write?.name === "update") {
    if (write.args.length > 1) throw new Skip("update()'s options");
    head = `${db}.updateTable(${key(table)}).set(${write.args[0]!.getText()})`;
  } else if (write?.name === "delete") {
    if (write.args.length > 0) throw new Skip("delete()'s options");
    head = `${db}.deleteFrom(${key(table)})`;
  } else head = `${db}.selectFrom(${key(table)})`;

  for (const step of write ? rest.slice(1) : rest) {
    if (step.name === "select") {
      chosen = step.args[0] ? literal(step.args[0], "the select") : "*";
      out.count = countOption(step.args[1]);
      out.returns = true;
      continue;
    }
    if (step.name === "single" || step.name === "maybeSingle") {
      out.rows = step.name === "single" ? "one" : "maybeOne";
      continue;
    }
    if (step.name === "throwOnError") throw new Skip("throwOnError()");
    const converted = filter(step, table);
    if (converted === null) throw new Skip(`.${step.name}()`);
    if (step.name === "limit" || step.name === "range") out.limited = true;
    tail += converted;
  }
  if (write) {
    if (EMBED_FILTERS.size > 0) throw new Skip("a write filters on an embed");
    out.query = head + tail + returning(chosen, table);
    return out;
  }
  if (chosen === undefined) throw new Skip("no select");
  if (out.count?.head) {
    out.query = `${head}.selectAll()${tail}`;
    return out;
  }
  const columns = selected(selection(chosen, table, table, []), table);
  for (const name of EMBED_FILTERS.keys()) throw new Skip(`filters on ${name}`);
  out.query = head + columns + EXISTS.join("") + tail;
  return out;
}

function convertCall(db: string, first: Step, rest: Step[]): Converted {
  const name = literal(first.args[0], "the function");
  const fn = schema.functions.get(name);
  if (!fn) throw new Skip(`no function is named ${name}`);
  HELPERS.add("dbCall");
  const args = first.args[1];
  let text = "{}";
  if (args) {
    if (Node.isObjectLiteralExpression(args)) {
      const list = args.getProperties().map((property) => {
        if (Node.isSpreadAssignment(property)) return property.getText();
        const arg = (property as { getName(): string }).getName();
        if (!fn.json.has(arg)) return property.getText();
        HELPERS.add("jsonArg");
        return Node.isPropertyAssignment(property)
          ? `${arg}: jsonArg(${property.getInitializerOrThrow().getText()})`
          : `${arg}: jsonArg(${arg})`;
      });
      text = `{ ${list.join(", ")} }`;
    } else if (fn.json.size > 0) throw new Skip("a function's JSON arguments are computed");
    else text = args.getText();
  }
  const source = `dbCall(${key(name)}, ${text})`;
  if (fn.returns === "scalar") {
    if (rest.length > 1 || (rest[0] && rest[0].name !== "single")) {
      throw new Skip("a scalar function is filtered");
    }
    HELPERS.add("fetchValue");
    return {
      query: `fetchValue(${db}, ${source})`,
      kind: "read",
      rows: "many",
      returns: true,
      limited: true,
      count: null,
      settled: true
    } as Converted;
  }
  const out: Converted = {
    query: `${db}.selectFrom(${source}.as(${key(name)})).selectAll()`,
    kind: "read",
    rows: "many",
    returns: true,
    limited: false,
    count: countOption(first.args[2])
  };
  for (const step of rest) {
    if (step.name === "single" || step.name === "maybeSingle") {
      out.rows = step.name === "single" ? "one" : "maybeOne";
      continue;
    }
    if (step.name === "select") throw new Skip("a function's select");
    const converted = filter(step, null);
    if (converted === null) throw new Skip(`.${step.name}()`);
    if (step.name === "limit" || step.name === "range") out.limited = true;
    out.query += converted;
  }
  return out;
}

/** The whole expression: the query, read as the code after it expects. */
function read(converted: Converted): string {
  if ((converted as { settled?: boolean }).settled) return converted.query;
  const { query, kind, rows, returns, limited, count } = converted;
  if (kind === "write" && !returns) {
    HELPERS.add("runWrite");
    return `runWrite(${query})`;
  }
  if (count?.head) {
    HELPERS.add("fetchCount");
    return `fetchCount(${query}, ${count.how})`;
  }
  // PostgREST returned at most this many, and said nothing.
  const capped =
    kind === "read" && rows === "many" && !limited
      ? `${query}.limit(MAX_ROWS)`
      : query;
  if (capped !== query) HELPERS.add("MAX_ROWS");
  if (count) {
    HELPERS.add("fetchCounted");
    return `fetchCounted(${capped}, ${count.how})`;
  }
  const helper = {
    one: "fetchOne",
    maybeOne: "fetchMaybeOne",
    many: "fetchMany"
  }[rows];
  HELPERS.add(helper);
  return `${helper}(${capped})`;
}

// --------------------------------------------------------------------- files

type Left = { at: string; why: string };

function rewrite(file: SourceFile, left: Left[]): number {
  let done = 0;
  for (let tried = 0; ; ) {
    const declared = file
      .getDescendantsOfKind(SyntaxKind.VariableDeclaration)
      .filter((d) => d.getInitializer() && chainOf(d.getInitializerOrThrow()));
    const next = declared[tried];
    if (!next) break;
    const before = [HELPERS, EMBEDS, KYSELY, LISTS].map((s) => new Set(s));
    try {
      rewriteSteps(next);
      done++;
    } catch (error) {
      if (!(error instanceof Skip)) throw error;
      [HELPERS, EMBEDS, KYSELY, LISTS].forEach((s, i) => restore(s, before[i]!));
      STEPS_LEFT.set(next.getInitializerOrThrow().getText(), error.message);
      tried++;
    }
  }
  let from = -1;
  for (;;) {
    const next = file
      .getDescendantsOfKind(SyntaxKind.CallExpression)
      .map(chainAt)
      .filter((chain) => chain !== null)
      .filter((chain) => chain.whole.getStart() > from)
      .sort((a, b) => a.whole.getStart() - b.whole.getStart())[0];
    if (!next) return done;
    from = next.whole.getStart();
    const line = next.whole.getStartLineNumber();
    const before = [HELPERS, EMBEDS, KYSELY, LISTS].map((s) => new Set(s));
    try {
      refuseShapes(next);
      const converted = convert(next);
      next.whole.replaceWithText(
        readsWhole(next) ? converted.query : read(converted)
      );
      done++;
    } catch (error) {
      if (!(error instanceof Skip)) throw error;
      [HELPERS, EMBEDS, KYSELY, LISTS].forEach((s, i) => restore(s, before[i]!));
      left.push({ at: `${file.getFilePath()}:${line}`, why: error.message });
    }
  }
}

const STEPS_LEFT = new Map<string, string>();

const bare = (node: Node): Node =>
  Node.isAsExpression(node) || Node.isParenthesizedExpression(node)
    ? bare(node.getExpression())
    : node;

/** The chain an expression is, when all of it is one. */
function chainOf(expression: Node): Chain | null {
  const whole = bare(expression);
  if (!Node.isCallExpression(whole)) return null;
  let node: Node = whole;
  while (Node.isCallExpression(node)) {
    const access: Node = node.getExpression();
    if (!Node.isPropertyAccessExpression(access)) return null;
    const chain = chainAt(node);
    if (chain && chain.whole === whole) return chain;
    node = access.getExpression();
  }
  return null;
}

/**
 * `let query = client.from(…)…; query = query.eq(…); return query.single()`:
 * the query stays a query until it is returned or awaited.
 */
function rewriteSteps(declaration: VariableDeclaration) {
  const name = declaration.getName();
  const chain = chainOf(declaration.getInitializerOrThrow())!;
  const start = convert(chain);
  if (start.kind === "write" && start.returns) throw new Skip("a write's rows");
  if (start.rows !== "many" || start.count?.head) {
    throw new Skip("it is read where it starts");
  }
  if ((start as { settled?: boolean }).settled) throw new Skip("a scalar");
  const table =
    chain.steps[0]!.name === "from"
      ? literal(chain.steps[0]!.args[0], "the table")
      : null;
  const scope =
    declaration.getFirstAncestor(
      (n) =>
        Node.isFunctionDeclaration(n) ||
        Node.isArrowFunction(n) ||
        Node.isFunctionExpression(n) ||
        Node.isMethodDeclaration(n)
    ) ?? declaration.getSourceFile();
  const edits: [Node, string][] = [[chain.whole, start.query]];
  let limited = start.limited;
  /** The steps after `query`, when `node` is `query.a().b()`. */
  const stepsOn = (node: Node): { steps: Step[]; whole: Node } => {
    const steps: Step[] = [];
    let whole = node;
    for (;;) {
      const access = whole.getParent();
      const call = access?.getParent();
      if (
        !access ||
        !Node.isPropertyAccessExpression(access) ||
        access.getExpression() !== whole ||
        !call ||
        !Node.isCallExpression(call)
      ) {
        return { steps, whole };
      }
      steps.push({
        name: access.getName(),
        args: call.getArguments() as Expression[],
        node: call
      });
      whole = call;
    }
  };
  const uses = scope
    .getDescendantsOfKind(SyntaxKind.Identifier)
    .filter((id) => id.getText() === name && id !== declaration.getNameNode());
  for (const use of uses) {
    const parent = use.getParentOrThrow();
    if (Node.isTypeQuery(parent)) continue;
    if (Node.isPropertyAccessExpression(parent) && parent.getNameNode() === use)
      continue;
    if (Node.isPropertyAssignment(parent) && parent.getNameNode() === use)
      continue;
    if (Node.isBinaryExpression(parent) && parent.getLeft() === use) {
      const right = chainOf(parent.getRight());
      if (right) {
        const other = convert(right);
        if (other.rows !== "many") throw new Skip("another query is read");
        edits.push([right.whole, other.query]);
        continue;
      }
      const value = bare(parent.getRight());
      if (
        Node.isConditionalExpression(value) ||
        Node.isCallExpression(value)
      ) {
        continue;
      }
      throw new Skip(`${name} is set to ${value.getKindName()}`);
    }
    if (
      Node.isCallExpression(parent) &&
      ["setGenericQueryFilters", "setSearchFilter"].includes(
        parent.getExpression().getText()
      )
    ) {
      const helper =
        parent.getExpression().getText() === "setSearchFilter"
          ? "applySearch"
          : "applyListFilters";
      LISTS.add(helper);
      edits.push([parent.getExpression(), helper]);
      if (helper === "applyListFilters") limited = true;
      continue;
    }
    const { steps, whole } = stepsOn(use);
    const last = steps.at(-1)?.name;
    const rows =
      last === "single" ? "one" : last === "maybeSingle" ? "maybeOne" : "many";
    const filters = rows === "many" ? steps : steps.slice(0, -1);
    const text = filters
      .map((step) => {
        const converted = filter(step, table);
        if (converted === null) throw new Skip(`.${step.name}()`);
        if (step.name === "limit" || step.name === "range") limited = true;
        return converted;
      })
      .join("");
    if (EMBED_FILTERS.size > 0) throw new Skip("a filter on an embed");
    const at = whole.getParentOrThrow();
    const reads = Node.isReturnStatement(at) || Node.isAwaitExpression(at);
    if (reads) {
      edits.push([
        whole,
        read({ ...start, query: name + text, rows, limited })
      ]);
    } else if (rows === "many") edits.push([whole, name + text]);
    else throw new Skip("it is read in an expression");
  }
  for (const [node, text] of edits.sort(
    (a, b) => b[0].getStart() - a[0].getStart()
  )) {
    node.replaceWithText(text);
  }
}

function restore(set: Set<string>, to: Set<string>) {
  for (const name of set) if (!to.has(name)) set.delete(name);
}

/** `fetchAllByIds(ids, (batch) => query)`: it reads the query itself. */
function readsWhole({ whole }: Chain): boolean {
  const arrow = whole.getParentIfKind(SyntaxKind.ArrowFunction);
  const call = arrow?.getParentIfKind(SyntaxKind.CallExpression);
  return /^fetchAll(ByIds|Records)?$/.test(call?.getExpression().getText() ?? "");
}

/** A query that is kept, to be added to, is not read where it is written. */
function refuseShapes({ whole }: Chain) {
  let node: Node = whole;
  let parent = node.getParentOrThrow();
  while (Node.isAsExpression(parent) || Node.isParenthesizedExpression(parent)) {
    node = parent;
    parent = node.getParentOrThrow();
  }
  if (
    Node.isVariableDeclaration(parent) ||
    (Node.isBinaryExpression(parent) &&
      parent.getOperatorToken().getText() === "=")
  ) {
    throw new Skip(
      `built in steps: ${STEPS_LEFT.get(whole.getText()) ?? "unknown"}`
    );
  }
  if (Node.isPropertyAccessExpression(parent)) {
    throw new Skip(`.${parent.getName()} on the query`);
  }
}

function imports(file: SourceFile) {
  const add = (from: string, names: string[]) => {
    if (names.length === 0) return;
    const existing = file.getImportDeclaration(
      (d) => d.getModuleSpecifierValue() === from && !d.isTypeOnly()
    );
    if (!existing) {
      file.addImportDeclaration({ moduleSpecifier: from, namedImports: names });
      return;
    }
    const have = new Set(existing.getNamedImports().map((n) => n.getName()));
    existing.addNamedImports(names.filter((name) => !have.has(name)));
  };
  const used = [...HELPERS].sort();
  add(
    "@carbon/database/query",
    used.filter((name) => name !== "databaseOf")
  );
  add(
    "@carbon/auth/database.server",
    used.filter((name) => name === "databaseOf")
  );
  add("kysely/helpers/postgres", [...EMBEDS].sort());
  add("kysely", [...KYSELY].sort());
  add("~/utils/list.server", [...LISTS].sort());
}

const project = new Project({ skipAddingFilesFromTsConfig: true });
const left: Left[] = [];
let total = 0;
for (const path of process.argv.slice(2).flatMap((glob) => globSync(glob))) {
  if (path.includes(".test.")) continue;
  HELPERS.clear();
  EMBEDS.clear();
  KYSELY.clear();
  LISTS.clear();
  const file = project.addSourceFileAtPath(path);
  const done = rewrite(file, left);
  if (done === 0) continue;
  imports(file);
  file.saveSync();
  total += done;
  process.stdout.write(`${path}: ${done}\n`);
}
const why = new Map<string, number>();
for (const { why: reason } of left) why.set(reason, (why.get(reason) ?? 0) + 1);
process.stdout.write(`\n${total} rewritten, ${left.length} left\n`);
for (const [reason, count] of [...why].sort((a, b) => b[1] - a[1])) {
  process.stdout.write(`  ${String(count).padStart(4)}  ${reason}\n`);
}
for (const { at, why: reason } of left) process.stdout.write(`${at}  ${reason}\n`);

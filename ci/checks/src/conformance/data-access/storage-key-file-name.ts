// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { defineCheck, type Violation } from "../../check";
import { typescript } from "../../sources/inputs";
import {
  isNamedMember,
  type Node,
  parseTypescript,
  walk
} from "../../sources/syntax";
import { lineOf } from "../../sources/text";

// Supabase Storage refuses a key holding any character outside a short ASCII
// list ("Invalid key"), so a picked file named "Induction — Staff.pdf" or
// "Révision.pdf" fails to upload when its name goes into the key as it is.
// `?`, `#` and `%` in a name change which key the URL names, and `/` makes a
// folder. A key built from a name passes it through `safeStorageFileName`
// (`@carbon/files`) or `stripSpecialCharacters` (`@carbon/utils/string`).
//
// The check follows the key a storage write is given (`upload`,
// `uploadToSignedUrl`, `createSignedUploadUrl`, and the destination of `move`
// and `copy`) through the file's own variables, path helpers, template
// literals and `+` to a raw `x.name` or `x?.name`, through `.trim()`, a case
// change or `.normalize()`. Any other call ends the trail:
// `${safeStorageFileName(file.name)}` passes, and so does an extension read
// with `file.name.split(".")`. A name read from a storage listing is already a
// valid key, but a write that reuses one is rare; it can say so with a
// sanitizer too. A name is followed to its declarations in the innermost
// function that declares it around the use.
export const storageKeyFileName = defineCheck({
  id: "storage-key-file-name",
  description:
    "A storage key never holds a raw `.name`: it passes through safeStorageFileName or stripSpecialCharacters, or storage refuses the upload with Invalid key.",
  provenance: {
    deprecates:
      "a file's name interpolated raw into a storage key (UserAttributesForm's person file, CompanyLogoForm's logo)",
    replacedBy:
      "safeStorageFileName (@carbon/files) or stripSpecialCharacters (@carbon/utils/string) around the name",
    since: "2026-12-07",
    guards: {
      rule: "packages/files/AGENTS.md",
      reason:
        "a file whose name holds an em dash, an accented letter or emoji cannot be uploaded: storage answers Invalid key"
    }
  },
  files: typescript,
  rule() {
    /** The argument of each storage write that is the key it writes. */
    const keyArgument = new Map([
      ["upload", 0],
      ["uploadToSignedUrl", 0],
      ["createSignedUploadUrl", 0],
      ["move", 1],
      ["copy", 1]
    ]);
    const mentionsWrite =
      /\.(?:upload|uploadToSignedUrl|createSignedUploadUrl|move|copy)\(/;
    const maxHops = 4;
    /** String methods whose result still holds the characters storage refuses. */
    const keepsCharacters = new Set([
      "trim",
      "trimStart",
      "trimEnd",
      "toLowerCase",
      "toUpperCase",
      "normalize"
    ]);

    return (file, contents) => {
      if (!mentionsWrite.test(contents) || !contents.includes(".name")) {
        return [];
      }
      const { program } = parseTypescript(file, contents);

      const isFunction = (node: Node) =>
        node.type === "FunctionDeclaration" ||
        node.type === "FunctionExpression" ||
        node.type === "ArrowFunctionExpression";

      // What each name in the file may hold, in the function it is declared
      // in: a variable's initializer, or a function (its returns are what a
      // call of it holds).
      type Declared = { value: Node; scope: Node };
      const declared = new Map<string, Declared[]>();
      const declare = (name: string, value: Node, ancestors: Node[]) => {
        const scope = ancestors.findLast(isFunction) ?? program;
        declared.set(name, [...(declared.get(name) ?? []), { value, scope }]);
      };
      const keys: Node[] = [];
      walk(program, (node, ancestors) => {
        if (
          node.type === "VariableDeclarator" &&
          node.id.type === "Identifier" &&
          node.init
        ) {
          declare(node.id.name, node.init, ancestors);
        } else if (node.type === "FunctionDeclaration" && node.id) {
          declare(node.id.name, node, ancestors);
        } else if (
          node.type === "CallExpression" &&
          isNamedMember(node.callee)
        ) {
          const index = keyArgument.get(node.callee.property.name);
          const key = index === undefined ? undefined : node.arguments[index];
          if (key) keys.push(key);
        }
      });

      /** What `name` holds where `use` reads it: its innermost declaration. */
      function valuesOf(name: string, use: Node): Node[] {
        const visible = (declared.get(name) ?? []).filter(
          ({ scope }) => scope.start <= use.start && use.end <= scope.end
        );
        const innermost = Math.max(...visible.map(({ scope }) => scope.start));
        return visible
          .filter(({ scope }) => scope.start === innermost)
          .map(({ value }) => value);
      }

      /** The expressions a function returns. */
      function returnsOf(fn: Node): Node[] {
        if (
          fn.type !== "FunctionDeclaration" &&
          fn.type !== "FunctionExpression" &&
          fn.type !== "ArrowFunctionExpression"
        ) {
          return [];
        }
        if (fn.body && fn.body.type !== "BlockStatement") return [fn.body];
        const returned: Node[] = [];
        if (!fn.body) return returned;
        walk(fn.body, (node) => {
          if (
            node.type === "FunctionDeclaration" ||
            node.type === "FunctionExpression" ||
            node.type === "ArrowFunctionExpression"
          ) {
            return false;
          }
          if (node.type === "ReturnStatement" && node.argument) {
            returned.push(node.argument);
          }
        });
        return returned;
      }

      /** Each raw `x.name` the key expression is built from. */
      function rawNames(node: Node, hops: number, seen: Set<Node>): Node[] {
        if (seen.has(node) || hops > maxHops) return [];
        seen.add(node);
        switch (node.type) {
          case "MemberExpression":
            return isNamedMember(node) && node.property.name === "name"
              ? [node]
              : [];
          case "TemplateLiteral":
            return node.expressions.flatMap((part) =>
              rawNames(part, hops, seen)
            );
          case "ChainExpression":
          case "ParenthesizedExpression":
          case "TSAsExpression":
          case "TSNonNullExpression":
            return rawNames(node.expression, hops, seen);
          case "ConditionalExpression":
            return [
              ...rawNames(node.consequent, hops, seen),
              ...rawNames(node.alternate, hops, seen)
            ];
          case "LogicalExpression":
          case "BinaryExpression":
            return [
              ...rawNames(node.left, hops, seen),
              ...rawNames(node.right, hops, seen)
            ];
          case "Identifier":
            return valuesOf(node.name, node).flatMap((value) =>
              rawNames(value, hops + 1, seen)
            );
          case "CallExpression":
            if (
              isNamedMember(node.callee) &&
              keepsCharacters.has(node.callee.property.name)
            ) {
              return rawNames(node.callee.object, hops, seen);
            }
            if (node.callee.type !== "Identifier") return [];
            return valuesOf(node.callee.name, node)
              .flatMap(returnsOf)
              .flatMap((value) => rawNames(value, hops + 1, seen));
          default:
            return [];
        }
      }

      const found = new Set<Node>();
      for (const key of keys) {
        for (const name of rawNames(key, 0, new Set())) found.add(name);
      }
      return [...found].map((name): Violation => ({
        file,
        line: lineOf(contents, name.start),
        snippet: contents.slice(name.start, name.end),
        message:
          "A storage key holds this name as it is: storage refuses a key with any character outside its ASCII list (Invalid key), and `?`, `#`, `%` or `/` change which key it names. Pass it through safeStorageFileName (@carbon/files) or stripSpecialCharacters (@carbon/utils/string)."
      }));
    };
  }
});

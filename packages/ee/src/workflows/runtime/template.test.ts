// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { describe, expect, it } from "vitest";
import type { Template } from "../definition/types";
import { createRuntimeContext } from "./fixtures";
import { renderTemplate } from "./resolve";
import { entityValue, primitiveValue } from "./values";

const template = (...parts: Template["parts"]): Template => ({
  kind: "template",
  parts
});

const text = (value: string) => ({ kind: "text" as const, text: value });

const ref = (output: string, path: string[] = []) => ({
  kind: "ref" as const,
  nodeId: "n1",
  output,
  path
});

describe("renderTemplate", () => {
  // A moment output, a created record and a foreign key all arrive as a bare id.
  it("fails the whole template when a part cannot be resolved", async () => {
    const ctx = createRuntimeContext();
    const result = await renderTemplate(
      template(text("Hello "), ref("missing")),
      ctx
    );

    expect(result).toEqual({
      ok: false,
      reason: "The step that produces this value did not run."
    });
  });
});

describe("renderTemplate with a link resolver", () => {
  // A record name is customer data: it must not be able to choose where the link points.
  // Every value is customer data, not only a record's name: in an html body or a
  // Slack message it must not become markup, a link or a mention.
  it("escapes a plain value and an unlinked record in html and slack", async () => {
    const ctx = createRuntimeContext({
      outputs: {
        n1: {
          name: primitiveValue("string", 'AT&T <Sales> "HQ"'),
          record: entityValue("purchaseOrder", "po_1", {
            purchaseOrderId: "<!channel>"
          })
        }
      }
    });
    const parts = template(text("<p>"), ref("name"), text(" "), ref("record"));

    expect(
      await renderTemplate(parts, ctx, { linkFor: () => null, format: "html" })
    ).toEqual({
      ok: true,
      value: primitiveValue(
        "string",
        "<p>AT&amp;T &lt;Sales&gt; &quot;HQ&quot; &lt;!channel&gt;"
      )
    });
    expect(await renderTemplate(parts, ctx, { format: "slack" })).toEqual({
      ok: true,
      value: primitiveValue(
        "string",
        '<p>AT&amp;T &lt;Sales&gt; "HQ" &lt;!channel&gt;'
      )
    });
  });

  // An entity with no page in the app: the id still reads, it just is not clickable.
});

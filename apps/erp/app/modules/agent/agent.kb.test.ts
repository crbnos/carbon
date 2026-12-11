// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { agentDocs } from "@carbon/content/agent-kb";
import { describe, expect, it } from "vitest";
import { readDoc, searchDocs } from "./agent.service";

// The first n distinct pages the hits point into (hits link to a section,
// `…/purchase-orders#fields`, and a page may contribute two).

// What one read_doc may put into the model's context. The chat model once had an 8k-token
// window, and one whole long page (batching, ~7k tokens) overflowed it.
const READ_BUDGET = 16_000;

describe("search_docs", () => {
  it("returns section URLs read_doc can open, with a short snippet", async () => {
    const hits = await searchDocs({ query: "operation batching", limit: 5 });
    expect(hits.length).toBeGreaterThan(0);
    for (const hit of hits) {
      expect(readDoc({ url: hit.url })).toMatchObject({ url: hit.url });
      expect(hit.snippet.length).toBeLessThanOrEqual(281);
    }
  });
});

describe("read_doc", () => {
  it("returns a long page as its intro and section links", () => {
    const result = readDoc({
      url: "https://docs.carbon.ms/docs/reference/batching"
    });
    const content = (result as { content: string }).content;
    expect(content).toContain("This page is long");
    expect(content).toContain(
      "https://docs.carbon.ms/docs/reference/batching#"
    );
  });

  it("keeps every page and section read within budget", () => {
    const over = agentDocs.flatMap((doc) => {
      const pageUrl = `https://docs.carbon.ms/${doc.slug.replace(/(^|\/)index$/, "")}`;
      const urls = [
        pageUrl,
        ...doc.sections
          .filter((s) => s.anchor)
          .map((s) => `${pageUrl}#${s.anchor}`)
      ];
      return urls.flatMap((url) => {
        const { content = "" } = readDoc({ url }) as { content?: string };
        return content.length > READ_BUDGET
          ? [`${url}: ${content.length}`]
          : [];
      });
    });
    expect(over).toEqual([]);
  });
});

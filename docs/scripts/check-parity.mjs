// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Usage: node scripts/check-parity.mjs capture <origin> <file> | compare <file> <origin>
// LIMIT=<n> captures every URL in EXTRA and the first n of the sitemap.
import { readFileSync, writeFileSync } from "node:fs";

const EXTRA = [
  "/",
  "/docs",
  "/docs/",
  "/guides",
  "/api",
  "/changelog",
  "/changelog/rss.xml",
  "/sitemap.xml",
  "/robots.txt",
  "/llms.txt",
  "/llms-full.txt",
  "/manifest.webmanifest",
  "/site.webmanifest",
  "/og?title=Jobs&eyebrow=Guide",
  "/api/search?query=purchase+order",
  "/api/search?query=job&tag=docs",
  "/api/status",
  "/no-such-page",
  "/docs/platform/deployment",
  "/docs/platform/architecture",
  "/docs/platform/single-sign-on",
  "/docs/reference/workflow-runs",
  "/docs/reference/api-keys",
  "/api-reference",
  "/api-reference/sales/customer",
  "/mcp",
  "/mcp/tools",
  "/mcp/tools/sales_getCustomers",
  "/mcp/authentication"
];

const pick = (html, re) => html.match(re)?.[1]?.trim() ?? null;
const text = (s) =>
  s
    ?.replace(/<[^>]+>/g, "")
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&amp;/g, "&")
    .trim();

async function probe(origin, path) {
  const res = await fetch(origin + path, { redirect: "manual" });
  const type = res.headers.get("content-type")?.split(";")[0] ?? null;
  const location = res.headers.get("location");
  const out = {
    status: res.status,
    type,
    location: location && location.replace(origin, "")
  };
  if (res.status >= 300 && res.status < 400)
    return { status: out.status, location: out.location };
  if (type === "text/html") {
    const html = await res.text();
    out.title = text(pick(html, /<title[^>]*>([^<]*)/));
    out.canonical = pick(html, /<link rel="canonical" href="([^"]*)"/);
    out.description = text(
      pick(html, /<meta name="description" content="([^"]*)"/)
    );
    out.ogImage = text(
      pick(html, /<meta property="og:image" content="([^"]*)"/)
    );
    out.h1 = text(pick(html, /<h1[^>]*>([\s\S]*?)<\/h1>/));
    const main = html.match(/<main[\s\S]*?<\/main>/)?.[0] ?? "";
    out.anchors = [...main.matchAll(/<(?:h2|h3|section)[^>]*\sid="([^"]+)"/g)]
      .map((m) => m[1])
      .sort();
  } else if (path === "/changelog/rss.xml") {
    const xml = await res.text();
    out.items = (xml.match(/<item>[\s\S]*?<\/item>/g) ?? []).map((i) =>
      i.replace(/<content:encoded>[\s\S]*<\/content:encoded>/, "")
    );
    out.bodies = (
      xml.match(/<content:encoded>[\s\S]*?<\/content:encoded>/g) ?? []
    ).map((b) =>
      text(b.replace("<![CDATA[", "").replace("]]>", "")).replace(/\s+/g, " ")
    );
  } else if (path === "/sitemap.xml") {
    out.urls = [...(await res.text()).matchAll(/<loc>([^<]+)/g)]
      .map((m) => m[1])
      .sort();
  } else if (/llms|robots|webmanifest/.test(path)) out.body = await res.text();
  else if (path.startsWith("/api/search"))
    out.first = (await res.json()).slice(0, 8).map((r) => r.url);
  return out;
}

async function run(origin) {
  const xml = await (await fetch(`${origin}/sitemap.xml`)).text();
  const pages = [...xml.matchAll(/<loc>([^<]+)/g)].map(
    (m) => new URL(m[1]).pathname
  );
  const paths = [
    ...new Set([
      ...EXTRA,
      ...pages.slice(0, Number(process.env.LIMIT ?? Infinity))
    ])
  ];
  const out = {};
  const queue = [...paths];
  await Promise.all(
    Array.from({ length: 6 }, async () => {
      for (let p = queue.shift(); p; p = queue.shift())
        out[p] = await probe(origin, p);
    })
  );
  return out;
}

const [cmd, a, b] = process.argv.slice(2);
if (cmd === "capture") {
  const out = await run(a);
  writeFileSync(b, JSON.stringify(out, null, 1));
  console.log(`captured ${Object.keys(out).length} URLs`);
} else {
  const want = JSON.parse(readFileSync(a, "utf8"));
  let bad = 0;
  const queue = Object.entries(want);
  await Promise.all(
    Array.from({ length: 6 }, async () => {
      for (let e = queue.shift(); e; e = queue.shift()) {
        const got = await probe(b, e[0]);
        for (const key of Object.keys(e[1])) {
          if (JSON.stringify(e[1][key]) === JSON.stringify(got[key])) continue;
          bad++;
          console.log(
            `${e[0]} ${key}\n  want ${JSON.stringify(e[1][key])?.slice(0, 300)}\n  got  ${JSON.stringify(got[key])?.slice(0, 300)}`
          );
        }
      }
    })
  );
  console.log(`${Object.keys(want).length} URLs, ${bad} differences`);
  process.exit(bad ? 1 : 0);
}

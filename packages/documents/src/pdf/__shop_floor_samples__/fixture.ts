// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Prototype harness for the shop floor documents plan. Not product code: delete this folder before review.
// Data: Tallgrass Aerosystems demo company, job J000006, read 2026-12-17. Item files: the demo asset package.
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

export const SAMPLES = __dirname;
export const OUT = join(SAMPLES, "out");
export const FILES = join(SAMPLES, "files");
mkdirSync(OUT, { recursive: true });

// biome-ignore lint: sample data
export const fx: any = JSON.parse(
  readFileSync(`${SAMPLES}/data/j000006-cover.json`, "utf8")
);

export function asset(name: string) {
  const type = name.endsWith(".png") ? "png" : "jpeg";
  return `data:image/${type};base64,${readFileSync(`${SAMPLES}/assets/${name}`).toString("base64")}`;
}

export const thumbnails: Record<string, string | null> = {
  cover: asset("cover-quick-access.jpg"),
  bay: null
};

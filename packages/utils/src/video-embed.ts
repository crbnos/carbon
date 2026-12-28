// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

export type VideoEmbed = { src: string; type: "loom" | "youtube" };

// `htmlContent` nodes store an embed as an HTML string. That string is
// untrusted: only a player URL matching this exactly is ever taken from it.
const EMBED_SRC = /src="(https:\/\/www\.(loom|youtube)\.com\/embed\/[\w-]+)"/;

/** The players need their own scripts and storage; nothing else. */
export const VIDEO_EMBED_SANDBOX =
  "allow-scripts allow-same-origin allow-presentation allow-popups";

/** The allowlisted player in an `htmlContent` node's `html`, if there is one. */
export function parseVideoEmbed(html: unknown): VideoEmbed | null {
  const match = typeof html === "string" ? html.match(EMBED_SRC) : null;
  return match
    ? { src: match[1]!, type: match[2] as VideoEmbed["type"] }
    : null;
}

/**
 * A rich-text document safe to store: each `htmlContent` node, at any depth,
 * is rebuilt from its player URL. One without a player becomes an empty
 * paragraph, because dropping it could leave a parent (`blockquote`,
 * `tableCell`) without the block its schema requires.
 */
export function sanitizeVideoEmbeds<T>(node: T): T {
  if (!node || typeof node !== "object") return node;
  const { type, attrs, content } = node as {
    type?: unknown;
    attrs?: { html?: unknown } | null;
    content?: unknown;
  };
  if (type === "htmlContent") {
    const embed = parseVideoEmbed(attrs?.html);
    return (
      embed
        ? {
            type,
            attrs: {
              html: `<iframe src="${embed.src}"></iframe>`,
              type: embed.type
            }
          }
        : { type: "paragraph" }
    ) as T;
  }
  return Array.isArray(content)
    ? { ...node, content: content.map(sanitizeVideoEmbeds) }
    : node;
}

// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { JSONContent } from "@tiptap/react";
import { type ReactNode, useId } from "react";
import { toRichTextDoc } from "./HTML";

export type MentionAttrs = { id: string; label: string };

type RenderMention = (attrs: MentionAttrs) => ReactNode;

type Mark = NonNullable<JSONContent["marks"]>[number];

const SAFE_HREF = /^(https?:|mailto:|tel:|\/|#)/i;
// The editor stores video embeds as an HTML string; only the iframe's source
// is taken from it, and only from these players.
const EMBED_SRC =
  /src="(https:\/\/www\.(?:loom\.com|youtube\.com)\/embed\/[\w-]+)"/;

const str = (value: unknown) => (typeof value === "string" ? value : undefined);
const num = (value: unknown) => (typeof value === "number" ? value : undefined);

function withMark(mark: Mark, children: ReactNode): ReactNode {
  const attrs = mark.attrs ?? {};
  switch (mark.type) {
    case "bold":
      return <strong>{children}</strong>;
    case "italic":
      return <em>{children}</em>;
    case "underline":
      return <u>{children}</u>;
    case "strike":
      return <s>{children}</s>;
    case "code":
      return (
        <code className="rounded-md bg-muted px-1.5 py-1 font-mono font-medium">
          {children}
        </code>
      );
    case "link": {
      const href = str(attrs.href);
      return href && SAFE_HREF.test(href) ? (
        <a
          href={href}
          target="_blank"
          rel="noopener noreferrer nofollow"
          className="text-muted-foreground underline underline-offset-[3px] transition-colors hover:text-primary"
        >
          {children}
        </a>
      ) : (
        children
      );
    }
    case "textStyle":
      return str(attrs.color) ? (
        <span style={{ color: str(attrs.color) }}>{children}</span>
      ) : (
        children
      );
    case "highlight":
      return (
        <mark style={{ backgroundColor: str(attrs.color) }}>{children}</mark>
      );
    default:
      return children;
  }
}

function renderNodes(
  nodes: JSONContent[] | undefined,
  renderMention: RenderMention | undefined
): ReactNode {
  return nodes?.map((node, i) => (
    // Read-only content: children never reorder, so the index is stable.
    <RichTextNode key={i} node={node} renderMention={renderMention} />
  ));
}

/** A read-only task: its checkbox is named by the task's own text. */
function TaskItem({
  checked,
  children
}: {
  checked: boolean;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <li className="my-4 flex items-start gap-2">
      <input
        type="checkbox"
        checked={checked}
        disabled
        readOnly
        aria-labelledby={id}
      />
      <div id={id}>{children}</div>
    </li>
  );
}

function RichTextNode({
  node,
  renderMention
}: {
  node: JSONContent;
  renderMention: RenderMention | undefined;
}): ReactNode {
  const attrs = node.attrs ?? {};
  const children = renderNodes(node.content, renderMention);

  switch (node.type) {
    case "text":
      return (node.marks ?? []).reduceRight<ReactNode>(
        (inner, mark) => withMark(mark, inner),
        node.text
      );
    case "paragraph":
      return <p>{children}</p>;
    case "heading": {
      const level = Math.min(Math.max(num(attrs.level) ?? 1, 1), 6);
      const Tag = `h${level}` as "h1";
      return <Tag>{children}</Tag>;
    }
    case "bulletList":
      return <ul className="list-outside list-disc">{children}</ul>;
    case "orderedList":
      return (
        <ol className="list-outside list-decimal" start={num(attrs.start)}>
          {children}
        </ol>
      );
    case "listItem":
      return <li>{children}</li>;
    case "taskList":
      return <ul className="not-prose pl-2">{children}</ul>;
    case "taskItem":
      return <TaskItem checked={attrs.checked === true}>{children}</TaskItem>;
    case "blockquote":
      return (
        <blockquote className="border-l-4 border-primary">
          {children}
        </blockquote>
      );
    case "codeBlock":
      return (
        <pre className="rounded-md border bg-muted p-5 font-mono font-medium text-muted-foreground">
          <code>{children}</code>
        </pre>
      );
    case "hardBreak":
      return <br />;
    case "horizontalRule":
      return <hr className="mb-6 mt-4 border-t border-muted-foreground" />;
    case "image":
    case "updatedImage": {
      const src = str(attrs.src);
      return src ? (
        <img
          src={src}
          alt={str(attrs.alt) ?? ""}
          title={str(attrs.title)}
          width={num(attrs.width)}
          height={num(attrs.height)}
          className="rounded-lg border border-muted"
        />
      ) : null;
    }
    case "table":
      return (
        <table>
          <tbody>{children}</tbody>
        </table>
      );
    case "tableRow":
      return <tr>{children}</tr>;
    case "tableHeader":
    case "tableCell": {
      const Cell = node.type === "tableHeader" ? "th" : "td";
      return (
        <Cell colSpan={num(attrs.colspan)} rowSpan={num(attrs.rowspan)}>
          {children}
        </Cell>
      );
    }
    case "mention": {
      const id = str(attrs.id);
      const label = str(attrs.label) ?? id ?? "";
      if (!id) return null;
      return renderMention ? (
        renderMention({ id, label })
      ) : (
        <span className="mention">@{label}</span>
      );
    }
    case "htmlContent": {
      const src = str(attrs.html)?.match(EMBED_SRC)?.[1];
      return src ? (
        <div className="relative aspect-video">
          <iframe
            src={src}
            title={str(attrs.type) ?? "video"}
            // The players need their own scripts and storage; nothing else.
            sandbox="allow-scripts allow-same-origin allow-presentation allow-popups"
            allowFullScreen
            className="absolute inset-0 size-full rounded-lg"
          />
        </div>
      ) : null;
    }
    default:
      // Unknown nodes show nothing rather than leaking raw markup.
      return null;
  }
}

/**
 * Read-only rich text from the editor's JSON, as React elements: no HTML
 * string, so nothing to sanitize. Mentions render through `renderMention`,
 * which lets a view make them its own components.
 */
export function RichText({
  content,
  renderMention,
  className
}: {
  content: JSONContent | null | undefined;
  renderMention?: RenderMention;
  className?: string;
}) {
  const doc = toRichTextDoc(content);
  return (
    <div className={className}>
      {doc?.type === "doc"
        ? renderNodes(doc.content, renderMention)
        : doc && <RichTextNode node={doc} renderMention={renderMention} />}
    </div>
  );
}

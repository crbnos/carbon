// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { createHash } from "node:crypto";
import type {
  MountIssue,
  MountNcConfig,
  MountNcPriority,
  MountNcProblem
} from "./nc-types";

/**
 * An NC as Carbon sends it, with every linked record already resolved to its
 * Mount id. Built by the source from current data, never from an event.
 */
export type CarbonNcForMount = {
  readableId: string;
  name: string;
  /** Plain text: the description, or the text of the issue's content. */
  details: string;
  priority: MountNcPriority | null;
  /** Routes the NC to Mount's customer NC type. */
  isCustomerComplaint: boolean;
  dueDate: string | null;
  quantity: number;
  unitNumbers: string[];
  partIds: string[];
  customerIds: string[];
  supplierIds: string[];
  /** One line on who raised it, where and when, added to the description. */
  raisedLine: string | null;
  carbonUrl: string;
};

/**
 * The fields Carbon keeps current for as long as the NC is open, keyed by
 * Mount field id. A field setup did not match is left out, never sent empty.
 */
export function buildOwnedFields(
  nc: CarbonNcForMount,
  config: MountNcConfig
): Record<string, unknown> {
  const { fields } = config;
  const owned: Record<string, unknown> = {};
  if (fields.quantity) owned[fields.quantity] = nc.quantity;
  if (fields.serials) {
    owned[fields.serials] = [...new Set(nc.unitNumbers)]
      .sort((a, b) => a.localeCompare(b))
      .join(", ");
  }
  if (fields.parts) owned[fields.parts] = sortedUnique(nc.partIds);
  if (fields.customer) owned[fields.customer] = sortedUnique(nc.customerIds);
  if (fields.supplier) owned[fields.supplier] = sortedUnique(nc.supplierIds);
  return owned;
}

/**
 * The create body. Title, description, type, severity and deadline go only
 * here: once the NC is in Mount, Mount owns them.
 */
export function buildCreateBody(
  nc: CarbonNcForMount,
  config: MountNcConfig
): Record<string, unknown> {
  const typeId = nc.isCustomerComplaint
    ? (config.types.customer ?? config.types.production)
    : config.types.production;
  const severity = nc.priority ? config.severity[nc.priority] : null;
  const initialStatus = config.statuses.find((status) => status.isDefault);

  const body: Record<string, unknown> = {
    identifier: nc.readableId,
    title: nc.name || nc.readableId,
    description: toMountRichText(
      [nc.details, nc.raisedLine, `Open in Carbon: ${nc.carbonUrl}`].filter(
        (line): line is string => Boolean(line?.trim())
      )
    ),
    ...buildOwnedFields(nc, config)
  };
  if (typeId) body.typeId = typeId;
  if (initialStatus) body.statusId = initialStatus.id;
  if (nc.dueDate) body.deadline = nc.dueDate;
  if (severity && config.fields.severity) {
    body[config.fields.severity] = severity;
  }
  return body;
}

/** A hash of each owned field, by Mount field id. */
export function hashOwnedFields(
  owned: Record<string, unknown>
): Record<string, string> {
  return Object.fromEntries(
    Object.entries(owned).map(([fieldId, value]) => [
      fieldId,
      createHash("sha256").update(JSON.stringify(value)).digest("hex")
    ])
  );
}

/**
 * Whether an NC's update waits: a failed send waits for its retry time, and
 * one Mount refused waits for Retry, as a create does.
 */
export function mountNcUpdateWaits(
  problem: MountNcProblem | null | undefined,
  now: string
): boolean {
  if (!problem) return false;
  if (problem.final) return true;
  return Boolean(
    problem.retryAt && Date.parse(problem.retryAt) > Date.parse(now)
  );
}

export type MountNcUpdateDecision =
  | { send: false }
  | {
      send: true;
      /** The fields to PATCH; empty when only a stale problem is cleared. */
      patch: Record<string, unknown>;
      sent: Record<string, string>;
    };

/**
 * What an open NC's update sends to Mount: only the owned fields whose value
 * changed in Carbon since the last send, so a field a Mount user edited since
 * is left alone until Carbon changes it. A field Carbon could not fill
 * completely (`leftOff`: a part or company with two matches in Mount) is
 * never sent, nor marked sent.
 */
export function decideMountNcUpdate({
  owned,
  sent,
  leftOff,
  problem,
  now
}: {
  owned: Record<string, unknown>;
  sent: Record<string, string> | null | undefined;
  leftOff: string[];
  problem: MountNcProblem | null | undefined;
  now: string;
}): MountNcUpdateDecision {
  if (mountNcUpdateWaits(problem, now)) return { send: false };
  const hashes = hashOwnedFields(owned);
  const patch: Record<string, unknown> = {};
  const next: Record<string, string> = { ...sent };
  for (const [fieldId, hash] of Object.entries(hashes)) {
    if (leftOff.includes(fieldId) || sent?.[fieldId] === hash) continue;
    patch[fieldId] = owned[fieldId];
    next[fieldId] = hash;
  }
  if (Object.keys(patch).length === 0 && !problem) return { send: false };
  return { send: true, patch, sent: next };
}

/**
 * The NC among those Mount holds under this NC's number that Carbon created:
 * the one whose description still links to this NC. A number taken by an NC
 * Carbon did not create (another company's sandbox, a manual entry) is never
 * adopted.
 */
export function findCarbonsMountNc(
  found: MountIssue[],
  carbonUrl: string
): MountIssue | null {
  const ours = found.filter((issue) =>
    richTextToPlain(issue.description).includes(carbonUrl)
  );
  return ours.length === 1 ? (ours[0] ?? null) : null;
}

/**
 * Mount's rich text is a ProseMirror document sent as a JSON string, one
 * paragraph per line.
 */
export function toMountRichText(lines: string[]): string {
  return JSON.stringify({
    type: "doc",
    content: lines.flatMap((line) =>
      line.split("\n").map((text) => ({
        type: "paragraph",
        attrs: { blockStyle: null, textAlign: null },
        ...(text ? { content: [{ type: "text", text }] } : {})
      }))
    )
  });
}

/**
 * Plain text of a rich-text value from Mount or of a Carbon issue's content.
 * Both are ProseMirror documents; Mount sends them as a JSON string. A value
 * that is not a document is returned as text.
 */
export function richTextToPlain(value: unknown): string {
  let doc = value;
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed.startsWith("{")) return trimmed;
    try {
      doc = JSON.parse(trimmed);
    } catch {
      return trimmed;
    }
  }
  const blocks: string[] = [];
  collectBlocks(doc, blocks);
  return blocks
    .map((block) => block.trim())
    .filter(Boolean)
    .join("\n");
}

const BLOCK_TYPES = new Set(["paragraph", "heading", "listItem", "codeBlock"]);

function collectBlocks(node: unknown, blocks: string[]) {
  if (!node || typeof node !== "object") return;
  const { type, content } = node as { type?: string; content?: unknown };
  if (type && BLOCK_TYPES.has(type)) {
    blocks.push(inlineText(node));
    return;
  }
  if (Array.isArray(content)) {
    for (const child of content) collectBlocks(child, blocks);
  }
}

function inlineText(node: unknown): string {
  if (!node || typeof node !== "object") return "";
  const { type, text, content } = node as {
    type?: string;
    text?: string;
    content?: unknown;
  };
  if (type === "text") return text ?? "";
  if (type === "hardBreak") return "\n";
  if (!Array.isArray(content)) return "";
  if (type === "listItem" || type === "bulletList" || type === "orderedList") {
    return content.map(inlineText).join(" ");
  }
  return content.map(inlineText).join("");
}

function sortedUnique(ids: string[]): string[] {
  return [...new Set(ids)].sort();
}

/** The parts of a loaded NC the payload needs, before Mount ids are known. */
export type LoadedNcForMount = {
  readableId: string;
  name: string;
  description: string | null;
  content: unknown;
  priority: MountNcPriority | null;
  typeName: string | null;
  dueDate: string | null;
  quantity: number | null;
  createdByName: string | null;
  items: { quantity: number }[];
  unitNumbers: string[];
  jobs: { readableId: string; operation: string | null }[];
};

/**
 * The NC as Carbon sends it. The quantity is the sum over its parts, or the
 * NC's own quantity when it has none. Customer complaints are told apart by
 * the issue type's name.
 */
export function toCarbonNcForMount(
  nc: LoadedNcForMount,
  linked: { partIds: string[]; customerIds: string[]; supplierIds: string[] },
  carbonUrl: string
): CarbonNcForMount {
  const itemQuantity = nc.items.reduce((sum, item) => sum + item.quantity, 0);
  const createdBy = nc.createdByName?.trim();
  const job = nc.jobs[0];
  const where = job
    ? job.operation
      ? ` at operation ${job.operation} of job ${job.readableId}`
      : ` on job ${job.readableId}`
    : "";
  return {
    readableId: nc.readableId,
    name: nc.name,
    details: (nc.description?.trim() || richTextToPlain(nc.content)).trim(),
    priority: nc.priority,
    isCustomerComplaint: /customer/i.test(nc.typeName ?? ""),
    dueDate: nc.dueDate,
    quantity: itemQuantity > 0 ? itemQuantity : (nc.quantity ?? 0),
    unitNumbers: nc.unitNumbers,
    partIds: linked.partIds,
    customerIds: linked.customerIds,
    supplierIds: linked.supplierIds,
    raisedLine: `Raised in Carbon${createdBy ? ` by ${createdBy}` : ""}${where}.`,
    carbonUrl
  };
}

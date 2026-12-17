// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Prototype layouts for the shop floor documents plan. Not product code: delete this folder before review.
import { RoundingMode, round } from "@carbon/database/precision";
import type { JSONContent } from "@carbon/react";
import { Document, Image, Page, Text, View } from "@react-pdf/renderer";
import { Fragment, type ReactNode } from "react";
import { generateQRCode } from "../../qr/qr-code";
import {
  documentValues,
  getDefaultTemplate,
  jobTravelerTexts,
  resolveTemplate
} from "../../template";
import { documentChrome } from "../blocks/documentChrome";
import { DocumentPage } from "../blocks/DocumentPage";
import { buildJobTravelerVars } from "../blocks/jobTraveler";
import { useDocFontFamily, useDocTheme } from "../blocks/tw";
import { makeConvert, markStyle } from "../components/Note";
import { fontHasItalic, getSafeFontFamily } from "../fonts";

const FONT = getSafeFontFamily(
  getDefaultTemplate("jobTraveler").settings.fontFamily
);
import JobTravelerPDF, { JobTravelerPageContent } from "../JobTravelerPDF";

// biome-ignore lint: sample data
type Any = any;

const C = {
  line: "#d1d5db",
  soft: "#e5e7eb",
  fill: "#f3f4f6",
  rec: "#eef6ee",
  muted: "#6b7280",
  ink: "#111827",
  accent: "#1d4ed8",
  warn: "#b45309"
};
const MES = "https://mes.carbon.ms";
export const PRINTED_AT = "Dec 17, 2026 16:45 UTC";

const UNIT: Record<string, string> = {
  "Total Hours": "hr",
  "Total Minutes": "min",
  "Hours/Piece": "hr/pc",
  "Minutes/Piece": "min/pc",
  "Seconds/Piece": "s/pc",
  "Hours/100 Pieces": "hr/100 pc",
  "Hours/1000 Pieces": "hr/1000 pc",
  "Minutes/100 Pieces": "min/100 pc",
  "Minutes/1000 Pieces": "min/1000 pc",
  "Pieces/Hour": "pc/hr",
  "Pieces/Minute": "pc/min"
};
const num = (v: number) => String(round(v, 4));
const fmtDateTime = (iso?: string | null) => {
  if (!iso) return "";
  const [d, t] = iso.split("T");
  const [y, m, day] = d.split("-");
  const mon = [
    "Jan",
    "Feb",
    "Mar",
    "Apr",
    "May",
    "Jun",
    "Jul",
    "Aug",
    "Sep",
    "Oct",
    "Nov",
    "Dec"
  ][Number(m) - 1];
  return `${mon} ${Number(day)}, ${y}${t ? ` ${t.slice(0, 5)}` : ""}`;
};

// ---------- primitives ----------

function SectionTitle({
  children,
  mt = 8
}: {
  children: ReactNode;
  mt?: number;
}) {
  return (
    <View
      minPresenceAhead={70}
      style={{
        marginTop: mt,
        marginBottom: 4,
        paddingVertical: 3,
        borderTopWidth: 0.75,
        borderBottomWidth: 0.75,
        borderColor: C.line,
        flexDirection: "row",
        justifyContent: "space-between"
      }}
    >
      <Text
        style={{
          fontSize: 7.5,
          fontWeight: 700,
          textTransform: "uppercase",
          color: C.ink
        }}
      >
        {children}
      </Text>
    </View>
  );
}

function Box({
  checked = false,
  size = 8
}: {
  checked?: boolean;
  size?: number;
}) {
  return (
    <View
      style={{
        width: size,
        height: size,
        borderWidth: 0.75,
        borderColor: C.ink,
        backgroundColor: checked ? C.ink : undefined
      }}
    />
  );
}

function Choice({ label, checked }: { label: string; checked?: boolean }) {
  return (
    <View
      style={{ flexDirection: "row", alignItems: "center", marginRight: 8 }}
    >
      <Box checked={checked} />
      <Text style={{ fontSize: 7.5, marginLeft: 3 }}>{label}</Text>
    </View>
  );
}

function WriteIn({ hint }: { hint?: string }) {
  return (
    <View
      style={{
        borderBottomWidth: 0.75,
        borderColor: C.muted,
        height: 12,
        justifyContent: "flex-end"
      }}
    >
      {hint ? (
        <Text style={{ fontSize: 6, color: C.muted, textAlign: "right" }}>
          {hint}
        </Text>
      ) : null}
    </View>
  );
}

type Col = {
  label: string;
  width: number | string;
  align?: "left" | "right" | "center";
};

function Table({
  cols,
  rows,
  fill,
  after
}: {
  cols: Col[];
  rows: ReactNode[][];
  fill?: (index: number) => string | undefined;
  after?: (index: number) => ReactNode;
}) {
  return (
    <View style={{ marginBottom: 4 }}>
      <View
        minPresenceAhead={36}
        style={{
          flexDirection: "row",
          backgroundColor: C.fill,
          borderBottomWidth: 0.75,
          borderColor: C.line
        }}
      >
        {cols.map((c, i) => (
          <Text
            key={i}
            style={{
              width: c.width,
              padding: 3,
              fontSize: 6.5,
              fontWeight: 700,
              textTransform: "uppercase",
              color: C.muted,
              textAlign: c.align ?? "left"
            }}
          >
            {c.label}
          </Text>
        ))}
      </View>
      {rows.map((cells, r) => (
        <Fragment key={r}>
          <View
            wrap={false}
            style={{
              flexDirection: "row",
              borderBottomWidth: 0.5,
              borderColor: C.soft,
              backgroundColor: fill?.(r)
            }}
          >
            {cells.map((cell, i) => (
              <View
                key={i}
                style={{
                  width: cols[i].width,
                  padding: 3,
                  justifyContent: "center"
                }}
              >
                {typeof cell === "string" || typeof cell === "number" ? (
                  <Text
                    style={{
                      fontSize: 7.5,
                      textAlign: cols[i].align ?? "left"
                    }}
                  >
                    {cell}
                  </Text>
                ) : (
                  cell
                )}
              </View>
            ))}
          </View>
          {after?.(r)}
        </Fragment>
      ))}
    </View>
  );
}

function KV({
  rows,
  columns = 3
}: {
  rows: [string, ReactNode][];
  columns?: number;
}) {
  const width = `${100 / columns}%`;
  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", marginBottom: 2 }}>
      {rows.map(([k, v], i) => (
        <View
          key={i}
          style={{
            width,
            flexDirection: "row",
            marginBottom: 2,
            paddingRight: 6
          }}
        >
          <Text style={{ fontSize: 7.5, color: C.muted, marginRight: 3 }}>
            {k}
          </Text>
          {typeof v === "string" ? (
            <Text style={{ fontSize: 7.5, fontWeight: 700, flex: 1 }}>{v}</Text>
          ) : (
            v
          )}
        </View>
      ))}
    </View>
  );
}

function Pill({
  children,
  color = C.ink
}: {
  children: ReactNode;
  color?: string;
}) {
  return (
    <Text
      style={{
        fontSize: 6.5,
        fontWeight: 700,
        color,
        borderWidth: 0.75,
        borderColor: color,
        borderRadius: 2,
        paddingHorizontal: 3,
        paddingVertical: 1,
        textTransform: "uppercase"
      }}
    >
      {children}
    </Text>
  );
}

// ---------- rich text with images, rules and a marker for anything else ----------

const PRINTABLE = new Set(["heading", "bulletList", "orderedList", "taskList"]);
const EMBED_SRC =
  /src="(https:\/\/www\.(?:loom\.com|youtube\.com)\/embed\/[\w-]+)"/;
const RICH_NODES = new Set([
  "image",
  "updatedImage",
  "table",
  "htmlContent",
  "codeBlock",
  "blockquote",
  "mention",
  "horizontalRule"
]);

type Parts = Record<string, { readableId: string; name: string }>;

/** True when a node tree holds anything a plain-text line would lose. */
export function hasRichContent(node?: JSONContent | null): boolean {
  if (!node) return false;
  if (RICH_NODES.has(node.type ?? "")) return true;
  if (node.marks?.some((m) => m.type === "textStyle" || m.type === "highlight"))
    return true;
  return (node.content ?? []).some(hasRichContent);
}

const needsOwnInline = (node: JSONContent) =>
  (node.content ?? []).some(
    (c) =>
      c.type === "mention" ||
      c.marks?.some((m) => m.type === "textStyle" || m.type === "highlight")
  );

function Inline({
  nodes,
  parts,
  allowItalic
}: {
  nodes: JSONContent[];
  parts?: Parts;
  allowItalic: boolean;
}) {
  return (
    <>
      {nodes.map((n, i) => {
        if (n.type === "hardBreak") return "\n";
        if (n.type === "mention") {
          const part = parts?.[n.attrs?.id];
          const label = part?.readableId ?? n.attrs?.label ?? n.attrs?.id;
          return (
            <Text key={i} style={{ fontWeight: 700 }}>
              {`@${label}${part?.name ? ` (${part.name})` : ""}`}
            </Text>
          );
        }
        const color = n.marks?.find((m) => m.type === "textStyle")?.attrs
          ?.color;
        const highlight = n.marks?.find((m) => m.type === "highlight")?.attrs
          ?.color;
        return (
          <Text
            key={i}
            style={{
              ...(markStyle(n.marks, allowItalic) ?? {}),
              ...(color ? { color } : {}),
              ...(highlight || n.marks?.some((m) => m.type === "highlight")
                ? { backgroundColor: highlight ?? "#fef08a" }
                : {})
            }}
          >
            {n.text}
          </Text>
        );
      })}
    </>
  );
}

export function RichText({
  content,
  parts
}: {
  content?: JSONContent | null;
  parts?: Parts;
}) {
  const theme = useDocTheme();
  const allowItalic = fontHasItalic(useDocFontFamily());
  const convert = makeConvert(theme, allowItalic);
  if (!content?.content?.length) return null;

  const block = (node: JSONContent, i: number): ReactNode => {
    switch (node.type) {
      case "paragraph":
        return needsOwnInline(node) ? (
          <Text key={i} style={{ marginBottom: 6 }}>
            <Inline
              nodes={node.content ?? []}
              parts={parts}
              allowItalic={allowItalic}
            />
          </Text>
        ) : (
          <Fragment key={i}>{convert(node)}</Fragment>
        );
      case "image":
      case "updatedImage":
        return (
          <View
            key={i}
            wrap={false}
            style={{ marginVertical: 4, alignItems: "flex-start" }}
          >
            <Image
              src={node.attrs?.src}
              style={{
                maxWidth: 320,
                maxHeight: 200,
                objectFit: "contain",
                borderWidth: 0.5,
                borderColor: C.line
              }}
            />
            {node.attrs?.alt ? (
              <Text style={{ fontSize: 7, color: C.muted, marginTop: 2 }}>
                {node.attrs.alt}
              </Text>
            ) : null}
          </View>
        );
      case "horizontalRule":
        return (
          <View
            key={i}
            style={{
              borderBottomWidth: 0.75,
              borderColor: C.line,
              marginVertical: 6
            }}
          />
        );
      case "blockquote":
        return (
          <View
            key={i}
            style={{
              borderLeftWidth: 2,
              borderColor: C.line,
              paddingLeft: 6,
              marginBottom: 6
            }}
          >
            {(node.content ?? []).map(block)}
          </View>
        );
      case "codeBlock":
        return (
          <View
            key={i}
            style={{ backgroundColor: C.fill, padding: 4, marginBottom: 6 }}
          >
            <Text style={{ fontFamily: "Courier", fontSize: 7.5 }}>
              {plain(node)}
            </Text>
          </View>
        );
      case "table":
        return (
          <View
            key={i}
            style={{
              borderTopWidth: 0.5,
              borderLeftWidth: 0.5,
              borderColor: C.line,
              marginBottom: 6
            }}
          >
            {(node.content ?? []).map((row, r) => (
              <View key={r} wrap={false} style={{ flexDirection: "row" }}>
                {(row.content ?? []).map((cell, c) => (
                  <View
                    key={c}
                    style={{
                      flex: Number(cell.attrs?.colspan ?? 1),
                      borderRightWidth: 0.5,
                      borderBottomWidth: 0.5,
                      borderColor: C.line,
                      padding: 3,
                      backgroundColor:
                        cell.type === "tableHeader" ? C.fill : undefined
                    }}
                  >
                    <Text
                      style={{
                        fontSize: 7.5,
                        fontWeight: cell.type === "tableHeader" ? 700 : 400
                      }}
                    >
                      <Inline
                        nodes={(cell.content ?? []).flatMap((p, k) => [
                          ...(k ? [{ type: "hardBreak" }] : []),
                          ...(p.content ?? [])
                        ])}
                        parts={parts}
                        allowItalic={allowItalic}
                      />
                    </Text>
                  </View>
                ))}
              </View>
            ))}
          </View>
        );
      case "htmlContent": {
        const src = String(node.attrs?.html ?? "").match(EMBED_SRC)?.[1];
        if (!src) break;
        const watch = src
          .replace("youtube.com/embed/", "youtube.com/watch?v=")
          .replace("loom.com/embed/", "loom.com/share/");
        return (
          <View
            key={i}
            wrap={false}
            style={{
              flexDirection: "row",
              alignItems: "center",
              marginBottom: 6
            }}
          >
            <Image
              src={generateQRCode(watch, 10)}
              style={{ width: 40, height: 40, marginRight: 6 }}
            />
            <View>
              <Text style={{ fontSize: 7.5, fontWeight: 700 }}>Video</Text>
              <Text style={{ fontSize: 7, color: C.muted }}>{watch}</Text>
            </View>
          </View>
        );
      }
      default:
        if (PRINTABLE.has(node.type ?? ""))
          return <Fragment key={i}>{convert(node)}</Fragment>;
    }
    return (
      <Text key={i} style={{ fontSize: 7.5, color: C.warn, marginBottom: 6 }}>
        [{node.type} not printable: open the operation in Carbon]
      </Text>
    );
  };

  return (
    <View style={{ fontSize: 8.5, color: theme.text }}>
      {content.content.map(block)}
    </View>
  );
}

// ---------- steps ----------

const plain = (node?: JSONContent | null): string =>
  !node
    ? ""
    : `${node.text ?? ""}${(node.content ?? []).map(plain).join(node.type === "doc" ? "\n" : "")}`.trim();

function stepSpec(step: Any): string {
  const req = step.required ? "Required. " : "";
  switch (step.type) {
    case "Measurement": {
      const u = step.unitOfMeasureCode ?? "";
      if (step.minValue != null && step.maxValue != null)
        return `${req}${num(step.minValue)} to ${num(step.maxValue)} ${u}`;
      if (step.minValue != null)
        return `${req}At least ${num(step.minValue)} ${u}`;
      if (step.maxValue != null)
        return `${req}At most ${num(step.maxValue)} ${u}`;
      return `${req}Measure (${u})`;
    }
    case "List":
      return `${req}One of: ${(step.listValues ?? []).join(", ")}`;
    case "File":
      return `${req}Upload in Carbon${step.fileTypes?.length ? ` (${step.fileTypes.join(", ")})` : ""}`;
    case "Inspection":
      return step.inspectionSpec
        ? `${req}Results per position`
        : step.photoCaptures?.items?.length
          ? `${req}Pass or fail, with photos`
          : `${req}Pass or fail`;
    case "Timestamp":
      return `${req}Date and time`;
    case "Person":
      return `${req}Name`;
    case "Value":
      return `${req}Text`;
    case "Task":
      return `${req}Do the task`;
    default:
      return `${req}Confirm`;
  }
}

function recordText(step: Any, rec: Any): string {
  if (rec.booleanValue != null) return rec.booleanValue ? "Yes" : "No";
  if (rec.numericValue != null)
    return `${num(rec.numericValue)} ${step.unitOfMeasureCode ?? ""}`.trim();
  if (rec.userValueName) return rec.userValueName;
  if (step.type === "Timestamp") return fmtDateTime(rec.value);
  return rec.value ?? "";
}

function RecordCell({ step }: { step: Any }) {
  switch (step.type) {
    case "List":
      return (
        <View style={{ flexDirection: "row", flexWrap: "wrap" }}>
          {(step.listValues ?? []).map((v: string) => (
            <Choice key={v} label={v} />
          ))}
        </View>
      );
    case "Checkbox":
    case "Task":
      return <Choice label="Done" />;
    case "Inspection":
      return (
        <View style={{ flexDirection: "row" }}>
          <Choice label="Go" />
          <Choice label="No-go" />
        </View>
      );
    case "File":
      return <Choice label="Uploaded" />;
    case "Measurement":
      return <WriteIn hint={step.unitOfMeasureCode ?? undefined} />;
    case "Timestamp":
      return <WriteIn hint="date  time" />;
    default:
      return <WriteIn />;
  }
}

function Slide({
  slide,
  tools,
  width = 170
}: {
  slide: Any;
  tools: Any[];
  width?: number;
}) {
  const pins: Any[] = slide.annotations ?? [];
  const toolName = (id?: string) =>
    tools.find((t: Any) => t.toolId === id)?.item?.name;
  if (!slide.src) {
    return (
      <View
        style={{
          width,
          marginRight: 8,
          marginBottom: 4,
          borderWidth: 0.5,
          borderColor: C.line,
          padding: 4
        }}
      >
        <Text style={{ fontSize: 7, color: C.warn }}>
          3D model slide: open the step in Carbon
        </Text>
        {slide.caption ? (
          <Text style={{ fontSize: 6.5, color: C.muted }}>{slide.caption}</Text>
        ) : null}
      </View>
    );
  }
  return (
    <View wrap={false} style={{ width, marginRight: 8, marginBottom: 4 }}>
      <View style={{ position: "relative" }}>
        <Image
          src={slide.src}
          style={{
            width,
            objectFit: "contain",
            borderWidth: 0.5,
            borderColor: C.line
          }}
        />
        {pins.map((p: Any, i: number) => (
          <View
            key={i}
            style={{
              position: "absolute",
              left: `${p.x * 100}%`,
              top: `${p.y * 100}%`,
              marginLeft: -6,
              marginTop: -6,
              width: 12,
              height: 12,
              borderRadius: 6,
              borderWidth: 1,
              borderColor: "#ffffff",
              backgroundColor: p.color ?? "#ef4444",
              alignItems: "center",
              justifyContent: "center"
            }}
          >
            <Text style={{ fontSize: 6.5, fontWeight: 700, color: "#ffffff" }}>
              {String(i + 1)}
            </Text>
          </View>
        ))}
      </View>
      {slide.caption ? (
        <Text style={{ fontSize: 6.5, color: C.muted, marginTop: 1 }}>
          {slide.caption}
        </Text>
      ) : null}
      {pins.map((p: Any, i: number) => (
        <Text key={i} style={{ fontSize: 6.5 }}>
          {[`${i + 1}.`, toolName(p.toolId), p.label]
            .filter(Boolean)
            .join("  ")}
        </Text>
      ))}
    </View>
  );
}

function PhotoSlots({
  captures,
  mode
}: {
  captures: Any;
  mode: "job" | "item";
}) {
  const items: Any[] = captures?.items ?? [];
  if (!items.length) return null;
  return (
    <View style={{ marginTop: 2 }}>
      <Text
        style={{
          fontSize: 7,
          fontWeight: 700,
          color: C.muted,
          marginBottom: 2
        }}
      >
        PHOTOS TO TAKE (uploaded in Carbon)
      </Text>
      <View style={{ flexDirection: "row", flexWrap: "wrap" }}>
        {items.map((it: Any) => (
          <View
            key={it.id}
            wrap={false}
            style={{ width: 120, marginRight: 8, marginBottom: 4 }}
          >
            {it.referenceSrc ? (
              <Image
                src={it.referenceSrc}
                style={{
                  width: 110,
                  objectFit: "contain",
                  borderWidth: 0.5,
                  borderColor: C.line
                }}
              />
            ) : null}
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                marginTop: 2
              }}
            >
              {mode === "job" ? <Box /> : null}
              <Text
                style={{ fontSize: 7, marginLeft: mode === "job" ? 3 : 0 }}
              >{`${it.label}${it.required ? " (required)" : " (optional)"}`}</Text>
            </View>
          </View>
        ))}
      </View>
    </View>
  );
}

function InspectionSpecTable({
  spec,
  mode
}: {
  spec: Any;
  mode: "job" | "item";
}) {
  if (!spec?.positions?.length && !spec?.metrics?.length) return null;
  const metrics: Any[] = spec.metrics ?? [];
  const files: Any[] = spec.files ?? [];
  const limit = (m: Any) =>
    m.min != null && m.max != null
      ? `${num(m.min)} to ${num(m.max)}`
      : m.min != null
        ? `min ${num(m.min)}`
        : m.max != null
          ? `max ${num(m.max)}`
          : "";
  const width = `${round((mode === "job" ? 56 : 85) / Math.max(1, metrics.length + files.length), 0, RoundingMode.Down)}%`;
  const cols: Col[] = [
    { label: "Position", width: "15%" },
    ...metrics.map((m: Any) => ({
      label: `${m.label}${m.unit ? ` (${m.unit})` : ""} ${limit(m)}`,
      width
    })),
    ...files.map((f: Any) => ({
      label: `${f.label}${f.required ? " *" : ""}`,
      width
    })),
    ...(mode === "job"
      ? [
          { label: "Result", width: "17%" },
          { label: "By", width: "12%" }
        ]
      : [])
  ];
  const positions: Any[] = spec.positions?.length
    ? spec.positions
    : [{ key: "1", label: "Result" }];
  return (
    <View style={{ marginTop: 2 }}>
      <Text
        style={{
          fontSize: 7,
          fontWeight: 700,
          color: C.muted,
          marginBottom: 2
        }}
      >
        {spec.source === "device"
          ? "RESULTS PER POSITION (recorded by the device in Carbon; write here only when Carbon is down)"
          : "RESULTS PER POSITION"}
      </Text>
      <Table
        cols={cols}
        rows={positions.map((p: Any) => [
          p.label,
          ...metrics.map((m: Any) =>
            mode === "job" ? <WriteIn hint={m.unit ?? undefined} /> : ""
          ),
          ...files.map(() =>
            mode === "job" ? <Choice label="In Carbon" /> : "Upload in Carbon"
          ),
          ...(mode === "job"
            ? [
                <View key="r" style={{ flexDirection: "row" }}>
                  <Choice label="Pass" />
                  <Choice label="Fail" />
                </View>,
                <WriteIn key="b" hint="name / PIN" />
              ]
            : [])
        ])}
      />
    </View>
  );
}

function StepDetail({
  step,
  tools,
  parts,
  mode
}: {
  step: Any;
  tools: Any[];
  parts?: Parts;
  mode: "job" | "item";
}) {
  const rich = hasRichContent(step.description);
  const slides: Any[] = (step.jobOperationStepSlide ?? [])
    .slice()
    .sort((a: Any, b: Any) => a.sortOrder - b.sortOrder);
  const stepTools = tools.filter((t: Any) =>
    (t.jobOperationToolStep ?? []).some(
      (l: Any) => l.jobOperationStepId === step.id
    )
  );
  const stepParts: Any[] = step.parts ?? [];
  if (
    !rich &&
    !slides.length &&
    !step.photoCaptures?.items?.length &&
    !step.inspectionSpec &&
    !stepTools.length &&
    !stepParts.length
  )
    return null;
  return (
    <View
      style={{
        marginLeft: "5%",
        paddingVertical: 3,
        paddingRight: 4,
        borderBottomWidth: 0.5,
        borderColor: C.soft
      }}
    >
      {rich ? <RichText content={step.description} parts={parts} /> : null}
      {slides.length ? (
        <View style={{ flexDirection: "row", flexWrap: "wrap" }}>
          {slides.map((sl: Any, i: number) => (
            <Slide key={i} slide={sl} tools={tools} />
          ))}
        </View>
      ) : null}
      {stepParts.length ? (
        <Text
          style={{ fontSize: 7 }}
        >{`Parts for this step: ${stepParts.map((p: Any) => `${p.readableId} x ${num(p.quantity)}`).join(", ")}`}</Text>
      ) : null}
      {stepTools.length ? (
        <Text
          style={{ fontSize: 7 }}
        >{`Tools for this step: ${stepTools.map((t: Any) => `${t.item?.readableId} ${t.item?.name}`).join(", ")}`}</Text>
      ) : null}
      <PhotoSlots captures={step.photoCaptures} mode={mode} />
      <InspectionSpecTable spec={step.inspectionSpec} mode={mode} />
    </View>
  );
}

export function StepsTable({
  steps,
  tools = [],
  parts,
  mode
}: {
  steps: Any[];
  tools?: Any[];
  parts?: Parts;
  mode: "job" | "item";
}) {
  if (!steps?.length) return null;
  const cols: Col[] =
    mode === "job"
      ? [
          { label: "#", width: "5%" },
          { label: "Step", width: "37%" },
          { label: "Type", width: "11%" },
          { label: "Requirement", width: "17%" },
          { label: "Record", width: "18%" },
          { label: "By / when", width: "12%" }
        ]
      : [
          { label: "#", width: "5%" },
          { label: "Step", width: "50%" },
          { label: "Type", width: "13%" },
          { label: "Requirement", width: "32%" }
        ];
  const rows = steps.map((step: Any, i: number) => {
    const rec = step.jobOperationStepRecord?.[0];
    const desc = hasRichContent(step.description)
      ? ""
      : plain(step.description);
    const name = (
      <View>
        <Text style={{ fontSize: 7.5, fontWeight: 700 }}>
          {step.name}
          {step.required ? " *" : ""}
        </Text>
        {desc ? (
          <Text
            style={{ fontSize: 7.5, marginTop: 1 }}
            hyphenationCallback={(w: string) => [w]}
          >
            {desc}
          </Text>
        ) : null}
        {step.nonConformanceActionId ? (
          <Text style={{ fontSize: 6.5, color: C.warn }}>
            Added by an open quality issue
          </Text>
        ) : null}
      </View>
    );
    const base: ReactNode[] = [String(i + 1), name, step.type, stepSpec(step)];
    if (mode === "item") return base;
    return [
      ...base,
      rec ? (
        <Text style={{ fontSize: 7.5, fontWeight: 700 }}>
          {recordText(step, rec)}
        </Text>
      ) : step.inspectionSpec ? (
        <Text style={{ fontSize: 6.5, color: C.muted }}>
          Per position, below
        </Text>
      ) : (
        <RecordCell step={step} />
      ),
      rec ? (
        <Text style={{ fontSize: 6.5, color: C.muted }}>
          {`${rec.createdByName}\n${fmtDateTime(rec.createdAt)}`}
        </Text>
      ) : (
        <WriteIn hint="name / PIN" />
      )
    ];
  });
  return (
    <Table
      cols={cols}
      rows={rows}
      fill={(i) =>
        mode === "job" && steps[i].jobOperationStepRecord?.length
          ? C.rec
          : undefined
      }
      after={(i) => (
        <StepDetail step={steps[i]} tools={tools} parts={parts} mode={mode} />
      )}
    />
  );
}

// ---------- operation sections ----------

const MINUTES: Record<string, (t: number, q: number) => number> = {
  "Total Hours": (t) => t * 60,
  "Total Minutes": (t) => t,
  "Hours/Piece": (t, q) => t * 60 * q,
  "Minutes/Piece": (t, q) => t * q,
  "Seconds/Piece": (t, q) => (t * q) / 60,
  "Hours/100 Pieces": (t, q) => (t * 60 * q) / 100,
  "Hours/1000 Pieces": (t, q) => (t * 60 * q) / 1000,
  "Minutes/100 Pieces": (t, q) => (t * q) / 100,
  "Minutes/1000 Pieces": (t, q) => (t * q) / 1000,
  "Pieces/Hour": (t, q) => (t ? (q / t) * 60 : 0),
  "Pieces/Minute": (t, q) => (t ? q / t : 0)
};

function plannedTotal(op: Any) {
  const q = op.operationQuantity ?? op.targetQuantity ?? 1;
  const total = (["setup", "labor", "machine"] as const).reduce(
    (sum, k) =>
      sum +
      (op[`${k}Time`]
        ? (MINUTES[op[`${k}Unit`]]?.(op[`${k}Time`], k === "setup" ? 1 : q) ??
          0)
        : 0),
    0
  );
  if (!total) return "";
  const h = round(total / 60, 0, RoundingMode.Down);
  const m = round(total % 60, 0);
  return h ? `${h} h ${m} min` : `${m} min`;
}

function timeText(op: Any) {
  const parts: string[] = [];
  if (op.setupTime)
    parts.push(
      `Setup ${num(op.setupTime)} ${UNIT[op.setupUnit] ?? op.setupUnit}`
    );
  if (op.laborTime)
    parts.push(
      `Labor ${num(op.laborTime)} ${UNIT[op.laborUnit] ?? op.laborUnit}`
    );
  if (op.machineTime)
    parts.push(
      `Machine ${num(op.machineTime)} ${UNIT[op.machineUnit] ?? op.machineUnit}`
    );
  return parts.join(" · ") || "No time set";
}

function QrRow({ op }: { op: Any }) {
  const codes: [string, string][] = [];
  const start = `${MES}/x/start/${op.id}`;
  if (op.jobOperationBatch) {
    codes.push(["Open batch in MES", `${MES}/x/operation/${op.id}`]);
  } else {
    if (op.operationType !== "Outside Processing") {
      if (op.setupTime > 0) codes.push(["Start setup", `${start}?type=Setup`]);
      codes.push(["Start labor", `${start}?type=Labor`]);
      if (op.machineTime > 0)
        codes.push(["Start machine", `${start}?type=Machine`]);
    }
    if (op.operationType === "Inspection")
      codes.push(["Open inspection", `${MES}/x/operation/${op.id}`]);
    codes.push(["Complete", `${MES}/x/end/${op.id}`]);
  }
  return (
    <View style={{ flexDirection: "row", gap: 10, marginVertical: 4 }}>
      {codes.map(([label, url]) => (
        <View key={label} style={{ alignItems: "center", width: 58 }}>
          <Image
            src={generateQRCode(url, 10)}
            style={{ width: 44, height: 44 }}
          />
          <Text style={{ fontSize: 6.5, marginTop: 1 }}>{label}</Text>
        </View>
      ))}
    </View>
  );
}

function MaterialsTable({
  materials,
  mode,
  all
}: {
  materials: Any[];
  mode: "job" | "item";
  all?: Any[];
}) {
  if (!materials?.length) return null;
  const cols: Col[] =
    mode === "job"
      ? [
          { label: "Item", width: "17%" },
          { label: "Description", width: "21%" },
          { label: "Per unit", width: "9%", align: "right" },
          { label: "Job total", width: "9%", align: "right" },
          { label: "Bin", width: "12%" },
          { label: "Method", width: "11%" },
          { label: "Tracking", width: "7%" },
          { label: "Issued", width: "7%", align: "right" },
          { label: "Lot / serial used", width: "7%" }
        ]
      : [
          { label: "Item", width: "24%" },
          { label: "Description", width: "34%" },
          { label: "Qty", width: "12%", align: "right" },
          { label: "Method", width: "18%" },
          { label: "Tracking", width: "12%" }
        ];
  const kids = (m: Any) =>
    (all ?? []).filter((k: Any) => k.kitParentId === m.id);
  const row = (m: Any, indent = false): ReactNode[] => {
    const tracking =
      m.requiresSerialTracking === "true"
        ? "Serial"
        : m.requiresBatchTracking === "true"
          ? "Batch"
          : "";
    const id = indent
      ? `  - ${m.itemReadableId ?? ""}`
      : (m.itemReadableId ?? "");
    const method = m.kit === "true" ? "Kit" : m.methodType;
    if (mode === "item")
      return [
        id,
        m.description,
        `${num(m.quantity)} ${m.unitOfMeasureCode ?? ""}`,
        method,
        tracking
      ];
    return [
      id,
      m.description,
      `${num(m.quantity)} ${m.unitOfMeasureCode ?? ""}`,
      `${num(m.estimatedQuantity ?? m.quantity)} ${m.unitOfMeasureCode ?? ""}`,
      m.methodType === "Make to Order" ? "WIP" : (m.storageUnitName ?? ""),
      method,
      tracking,
      num(m.quantityIssued),
      tracking ? <WriteIn /> : ""
    ];
  };
  const rows = materials.flatMap((m: Any) => [
    row(m),
    ...kids(m).map((k: Any) => row(k, true))
  ]);
  return <Table cols={cols} rows={rows} />;
}

function ToolsTable({ tools, mode }: { tools: Any[]; mode: "job" | "item" }) {
  if (!tools?.length) return null;
  const cols: Col[] = [
    { label: "Tool", width: "28%" },
    { label: "Name", width: "40%" },
    { label: "Qty", width: "12%", align: "right" },
    { label: mode === "job" ? "Tool ID used" : "", width: "20%" }
  ];
  return (
    <Table
      cols={cols}
      rows={tools.map((t: Any) => [
        t.item?.readableId ?? t.readableId ?? "",
        t.item?.name ?? t.name ?? "",
        num(t.quantity),
        mode === "job" ? <WriteIn /> : ""
      ])}
    />
  );
}

function ParametersTable({ params }: { params: Any[] }) {
  if (!params?.length) return null;
  return (
    <Table
      cols={[
        { label: "Parameter", width: "40%" },
        { label: "Value", width: "60%" }
      ]}
      rows={params.map((p: Any) => [p.key, p.value])}
    />
  );
}

export function AssemblySteps({
  ai,
  images,
  mode
}: {
  ai: Any;
  images: Record<string, string>;
  mode: "job" | "item";
}) {
  return (
    <View>
      <Text style={{ fontSize: 7.5, color: C.muted, marginBottom: 3 }}>
        {`${ai.name}, version ${ai.version}. ${ai.steps.length} steps.`}
      </Text>
      {ai.steps.map((s: Any) => (
        <View
          key={s.order}
          wrap={false}
          style={{
            flexDirection: "row",
            borderBottomWidth: 0.5,
            borderColor: C.soft,
            paddingVertical: 4
          }}
        >
          <View style={{ width: 190 }}>
            {s.slides.map((slide: Any) => (
              <View key={slide.image}>
                <Image
                  src={images[slide.image]}
                  style={{
                    width: 180,
                    objectFit: "contain",
                    borderWidth: 0.5,
                    borderColor: C.line
                  }}
                />
                <Text style={{ fontSize: 6.5, color: C.muted, marginTop: 1 }}>
                  {slide.caption}
                </Text>
              </View>
            ))}
          </View>
          <View style={{ flex: 1, paddingLeft: 6 }}>
            <View
              style={{ flexDirection: "row", justifyContent: "space-between" }}
            >
              <Text
                style={{ fontSize: 8.5, fontWeight: 700 }}
              >{`Step ${s.order} · ${s.stage}`}</Text>
              {mode === "job" ? <Choice label="Done" /> : null}
            </View>
            <Text style={{ fontSize: 8, marginTop: 2, marginBottom: 3 }}>
              {s.instruction}
            </Text>
            {s.materials.map((m: Any) => (
              <Text
                key={m.readableId}
                style={{ fontSize: 7.5 }}
              >{`Material: ${m.readableId}  ${m.name}  x ${num(m.quantity)}`}</Text>
            ))}
            {s.tools.map((t: Any) => (
              <Text
                key={t.readableId}
                style={{ fontSize: 7.5 }}
              >{`Tool: ${t.readableId}  ${t.name}  x ${num(t.quantity)}`}</Text>
            ))}
            {mode === "job" ? (
              <View style={{ marginTop: 4, width: 120 }}>
                <WriteIn hint="name / PIN" />
              </View>
            ) : null}
          </View>
        </View>
      ))}
    </View>
  );
}

const STANDARD: Record<string, string> = {
  ISO_2859_1: "ISO 2859-1",
  ANSI_Z1_4: "ANSI Z1.4"
};

function samplingText(sampling: Any) {
  const t = sampling?.samplingPlanType ?? "All";
  if (t === "All") return "Inspect every unit";
  if (t === "First") return "First article only";
  if (t === "Percentage")
    return `${sampling.samplingPercentage ?? ""}% of the lot`;
  return `AQL ${sampling.samplingAql ?? sampling.aql ?? ""}, level ${sampling.samplingInspectionLevel ?? sampling.inspectionLevel ?? ""}, ${sampling.samplingSeverity ?? sampling.severity ?? ""}`;
}

function limits(f: Any) {
  if (f.type !== "Measurement" || f.nominalValue == null)
    return { range: "", nominal: "" };
  const n = Number(f.nominalValue);
  const plus = Math.abs(Number(f.tolerancePlus ?? 0));
  const minus = Math.abs(Number(f.toleranceMinus ?? 0));
  const decimals = Math.max(
    ...[f.nominalValue, f.tolerancePlus, f.toleranceMinus].map(
      (v) => (String(v ?? "").split(".")[1] ?? "").length
    )
  );
  const digits = Math.min(decimals, 4);
  const fix = (v: number) => {
    const [whole, fraction = ""] = String(round(v, digits)).split(".");
    return digits ? `${whole}.${fraction.padEnd(digits, "0")}` : whole;
  };
  return {
    range: `${fix(n - minus)} to ${fix(n + plus)} ${f.unit ?? ""}`.trim(),
    nominal: `${num(n)} +${num(plus)}/-${num(minus)}`
  };
}

export function InspectionFeatures({
  plan,
  op,
  lot,
  unit,
  mode
}: {
  plan: Any;
  op?: Any;
  lot?: Any;
  unit?: string;
  mode: "job" | "item";
}) {
  const n =
    lot?.sampleSize ??
    (plan.sampling?.samplingPlanType === "All"
      ? Math.max(1, round(op?.operationQuantity ?? 1, 0, RoundingMode.Down))
      : null);
  const sampleCols = mode === "job" ? Math.min(n ?? 1, 5) : 0;
  const cols: Col[] = [
    { label: "Characteristic", width: mode === "job" ? "27%" : "40%" },
    { label: "Limits", width: mode === "job" ? "15%" : "20%" },
    { label: "Nominal / tol.", width: mode === "job" ? "11%" : "15%" },
    { label: "Gauge type", width: mode === "job" ? "12%" : "20%" },
    ...(mode === "item" ? [{ label: "Type", width: "5%" }] : []),
    ...Array.from({ length: sampleCols }, (_, i) => ({
      label:
        (lot?.sampleSerial ?? unit) && sampleCols === 1
          ? `Unit ${lot?.sampleSerial ?? unit}`
          : `Sample ${i + 1}`,
      width: `${round(23 / sampleCols, 0, RoundingMode.Down)}%`
    })),
    ...(mode === "job" ? [{ label: "By / when", width: "12%" }] : [])
  ];
  const rows = plan.features.map((f: Any) => {
    const l = limits(f);
    const base: ReactNode[] = [
      f.description ? `${f.label}: ${f.description}` : f.label,
      l.range,
      l.nominal,
      f.gaugeTypeName ?? ""
    ];
    if (mode === "item") return [...base, f.type];
    const m = lot?.measurements?.[f.id];
    const cell = m ? (
      <Text
        style={{ fontSize: 7.5, fontWeight: 700 }}
      >{`${m.value != null ? `${num(m.value)} ${f.unit ?? ""}  ` : ""}${m.status === "Passed" ? "Pass" : m.status === "Failed" ? "Fail" : ""}`}</Text>
    ) : f.type === "Measurement" ? (
      <WriteIn hint={f.unit ?? undefined} />
    ) : f.type === "File" ? (
      <Choice label="Uploaded in Carbon" />
    ) : f.type === "Value" ? (
      <WriteIn />
    ) : (
      <View style={{ flexDirection: "row" }}>
        <Choice label="Go" />
        <Choice label="No-go" />
      </View>
    );
    return [
      ...base,
      ...Array.from({ length: sampleCols }, () => cell),
      m ? (
        <Text
          style={{ fontSize: 6.5, color: C.muted }}
        >{`${m.by}\n${fmtDateTime(m.at)}`}</Text>
      ) : (
        <WriteIn hint="name / PIN" />
      )
    ];
  });
  const lotLine =
    mode === "item"
      ? `Sampling: ${samplingText(plan.sampling)}.`
      : lot
        ? `Lot ${lot.inspectionId}, ${lot.status}${lot.dispositionedAt ? ` (closed by ${lot.dispositionedByName}, ${fmtDateTime(lot.dispositionedAt)})` : ""}. ${samplingText(lot)} under ${STANDARD[lot.samplingStandard] ?? lot.samplingStandard}. Lot size ${lot.lotSize}, sample ${lot.sampleSize}, accept ${lot.acceptanceNumber} / reject ${lot.rejectionNumber}${lot.codeLetter ? `, code letter ${lot.codeLetter}` : ""}.`
        : `Lot number assigned when the operation is first opened in Carbon. ${samplingText(plan.sampling)}; sample ${n ?? "per plan"}.`;
  return (
    <View>
      <Text
        style={{ fontSize: 7.5, color: C.muted, marginBottom: 1 }}
      >{`${plan.name}, version ${plan.version}.`}</Text>
      <Text style={{ fontSize: 7.5, color: C.muted, marginBottom: 3 }}>
        {lotLine}
      </Text>
      {(n ?? 1) > sampleCols && mode === "job" ? (
        <Text
          style={{ fontSize: 7, color: C.warn, marginBottom: 2 }}
        >{`Sample of ${n}: record samples ${sampleCols + 1} to ${n} in Carbon, or on the continuation sheet.`}</Text>
      ) : null}
      <Table
        cols={cols}
        rows={rows}
        fill={(i) =>
          lot?.measurements?.[plan.features[i].id] ? C.rec : undefined
        }
      />
      {plan.parameters?.length ? (
        <>
          <SectionTitle>Plan parameters</SectionTitle>
          <ParametersTable params={plan.parameters} />
        </>
      ) : null}
      {plan.workInstruction?.content?.length ? (
        <>
          <SectionTitle>Plan instructions</SectionTitle>
          <RichText content={plan.workInstruction} />
        </>
      ) : null}
      {plan.drawing ? (
        <Text
          style={{ fontSize: 7, color: C.muted }}
        >{`Drawing with balloons: ${plan.drawing}, appended after this traveler.`}</Text>
      ) : null}
    </View>
  );
}

function SignOff({ labels }: { labels: string[] }) {
  return (
    <View wrap={false} style={{ flexDirection: "row", gap: 12, marginTop: 6 }}>
      {labels.map((l) => (
        <View key={l} style={{ flex: 1 }}>
          <WriteIn />
          <Text style={{ fontSize: 6.5, color: C.muted, marginTop: 1 }}>
            {l}
          </Text>
        </View>
      ))}
    </View>
  );
}

function NotesAtPrint({ notes }: { notes: Any[] }) {
  if (!notes?.length) return null;
  return (
    <>
      <SectionTitle>{`Notes in Carbon at print time (${notes.length})`}</SectionTitle>
      {notes.map((n: Any, i: number) => (
        <View
          key={i}
          wrap={false}
          style={{ flexDirection: "row", marginBottom: 2 }}
        >
          <Text
            style={{ fontSize: 7, color: C.muted, width: 120 }}
          >{`${n.by}, ${fmtDateTime(n.at)}`}</Text>
          <Text style={{ fontSize: 7.5, flex: 1 }}>{n.text}</Text>
        </View>
      ))}
    </>
  );
}

function QualityAtPrint({
  actions,
  issues
}: {
  actions?: Any[];
  issues?: Any[];
}) {
  if (!actions?.length && !issues?.length) return null;
  return (
    <View
      wrap={false}
      style={{
        borderWidth: 0.75,
        borderColor: C.warn,
        padding: 4,
        marginTop: 6
      }}
    >
      <Text
        style={{ fontSize: 7, fontWeight: 700, color: C.warn, marginBottom: 2 }}
      >
        OPEN QUALITY ISSUES AT PRINT TIME
      </Text>
      {(actions ?? []).map((a: Any, i: number) => (
        <View key={i} style={{ marginBottom: 2 }}>
          <Text
            style={{ fontSize: 7.5, fontWeight: 700 }}
          >{`${a.nonConformanceId} · ${a.actionType}`}</Text>
          <RichText content={a.notes} />
        </View>
      ))}
      {issues?.length ? (
        <Text
          style={{ fontSize: 7.5 }}
        >{`Issues linked to this operation: ${issues.map((x: Any) => `${x.nonConformanceId} (${x.status})`).join(", ")}`}</Text>
      ) : null}
    </View>
  );
}

export function OperationSection({
  op,
  materials,
  ctx,
  mode
}: {
  op: Any;
  materials: Any[];
  ctx: { fx: Any; images: Record<string, string>; serials?: Any[] };
  mode: "job" | "item";
}) {
  const { fx, images } = ctx;
  const opMaterials = materials.filter(
    (m: Any) => m.jobOperationId === op.id && !m.kitParentId
  );
  const plan = op.inspectionDocumentId
    ? fx.inspections[op.inspectionDocumentId]
    : null;
  const lot = fx.lots?.[op.id];
  const ai =
    op.operationType === "Assembly" &&
    fx.assemblyInstruction.operationOrder === op.order
      ? fx.assemblyInstruction
      : null;
  const recorded = (op.jobOperationStep ?? []).filter(
    (s: Any) => s.jobOperationStepRecord?.length
  ).length;
  const parts: Parts = Object.fromEntries(
    materials.map((m: Any) => [
      m.itemId,
      { readableId: m.itemReadableId, name: m.description }
    ])
  );
  const total = plannedTotal(op);
  const meta: [string, ReactNode][] = [
    ["Process", op.processName ?? ""],
    ["Work center", op.workCenterName ?? ""],
    ["Expected", timeText(op)]
  ];
  if (mode === "job" && total) meta.push(["Planned total", total]);
  if (op.procedure)
    meta.push(["Procedure", `${op.procedure.name} v${op.procedure.version}`]);
  if (mode === "job") {
    meta.push([
      "Quantity",
      `${num(op.operationQuantity ?? op.targetQuantity ?? 0)} ${ctx.fx.job.unitOfMeasureCode}`
    ]);
    if (op.dueDate && op.dueDate !== fx.job.dueDate)
      meta.push(["Needed by", fmtDateTime(op.dueDate)]);
    meta.push([
      "Status at print",
      `${op.status}${recorded ? ` (${recorded} of ${op.jobOperationStep.length} steps recorded)` : ""}`
    ]);
    if (op.quantityComplete || op.quantityScrapped || op.quantityReworked)
      meta.push([
        "Done at print",
        [
          op.quantityComplete ? `${num(op.quantityComplete)} complete` : "",
          op.quantityScrapped ? `${num(op.quantityScrapped)} scrapped` : "",
          op.quantityReworked ? `${num(op.quantityReworked)} reworked` : ""
        ]
          .filter(Boolean)
          .join(", ")
      ]);
    if (op.operationOrder === "With Previous")
      meta.push(["Runs", "With previous operation"]);
    if (op.assigneeName) meta.push(["Assigned to", op.assigneeName]);
    if (op.tags?.length) meta.push(["Tags", op.tags.join(", ")]);
  }
  const batch = mode === "job" ? op.jobOperationBatch : null;
  return (
    <View
      style={{
        borderTopWidth: 1.25,
        borderColor: C.ink,
        paddingTop: 5,
        marginTop: 10
      }}
    >
      <View wrap={false} minPresenceAhead={120}>
        <View
          style={{
            flexDirection: "row",
            justifyContent: "space-between",
            alignItems: "center",
            marginBottom: 3
          }}
        >
          <Text
            style={{ fontSize: 11, fontWeight: 700 }}
          >{`Op ${num(op.order)}  ${op.description}`}</Text>
          <View style={{ flexDirection: "row", gap: 4 }}>
            {op.reworkId ? (
              <Pill color={C.warn}>
                {op.correctionName
                  ? `Correction: ${op.correctionName}`
                  : "Rework"}
              </Pill>
            ) : null}
            <Pill>{op.operationType}</Pill>
          </View>
        </View>
        <KV rows={meta} />
        {batch ? (
          <View
            style={{
              borderWidth: 0.75,
              borderColor: C.line,
              padding: 4,
              marginVertical: 3
            }}
          >
            <Text
              style={{ fontSize: 7.5, fontWeight: 700 }}
            >{`Runs in batch ${batch.readableId}: timer and completion are shared with the other jobs in the batch.`}</Text>
            {batch.notes ? (
              <Text style={{ fontSize: 7.5 }}>{batch.notes}</Text>
            ) : null}
          </View>
        ) : null}
        {mode === "job" ? <QrRow op={op} /> : null}
      </View>

      {mode === "job" ? (
        <QualityAtPrint actions={op.qualityActions} issues={op.openIssues} />
      ) : null}
      {op.jobOperationParameter?.length ? (
        <>
          <SectionTitle>Parameters</SectionTitle>
          <ParametersTable params={op.jobOperationParameter} />
        </>
      ) : null}
      {op.jobOperationTool?.length ? (
        <>
          <SectionTitle>Tools</SectionTitle>
          <ToolsTable tools={op.jobOperationTool} mode={mode} />
        </>
      ) : null}
      {opMaterials.length ? (
        <>
          <SectionTitle>Materials for this operation</SectionTitle>
          <MaterialsTable materials={opMaterials} all={materials} mode={mode} />
        </>
      ) : null}
      {op.workInstruction?.content?.length ? (
        <>
          <SectionTitle>Work instructions</SectionTitle>
          <RichText content={op.workInstruction} parts={parts} />
        </>
      ) : null}
      {ai ? (
        <>
          <SectionTitle>Assembly instructions</SectionTitle>
          <AssemblySteps ai={ai} images={images} mode={mode} />
        </>
      ) : null}
      {op.jobOperationStep?.length ? (
        <>
          <SectionTitle>
            {mode === "job"
              ? "Steps (* required; green rows recorded in Carbon before printing)"
              : "Steps (* required)"}
          </SectionTitle>
          <StepsTable
            steps={op.jobOperationStep}
            tools={op.jobOperationTool ?? []}
            parts={parts}
            mode={mode}
          />
        </>
      ) : null}
      {plan ? (
        <>
          <SectionTitle>
            {mode === "job" && lot
              ? "Inspection plan (green rows recorded in Carbon before printing)"
              : "Inspection plan"}
          </SectionTitle>
          <InspectionFeatures
            plan={plan}
            op={op}
            lot={lot}
            unit={
              ctx.serials?.length === 1 ? ctx.serials[0].readableId : undefined
            }
            mode={mode}
          />
        </>
      ) : null}
      {mode === "job" ? (
        <>
          <NotesAtPrint notes={op.notes} />
          <SectionTitle>Operator notes</SectionTitle>
          <View
            style={{ height: 26, borderWidth: 0.75, borderColor: C.line }}
          />
          <SignOff
            labels={[
              "Operator signature / date",
              ...(op.operationType === "Inspection"
                ? ["Inspector signature / date"]
                : [])
            ]}
          />
        </>
      ) : null}
    </View>
  );
}

// ---------- job traveler (ENG-426 + ENG-193 + MES parity) ----------

export function MethodBanner({
  method,
  fx,
  parent
}: {
  method: Any;
  fx: Any;
  parent?: string;
}) {
  const config = fx.job.configuration ?? {};
  const serials: Any[] = method.serials ?? [];
  const rows: [string, ReactNode][] = [
    ["Item", `${method.item.readableIdWithRevision}  ${method.item.name}`],
    [
      "Method version",
      `V${method.makeMethod.version}${method.makeMethod.status ? ` ${method.makeMethod.status}` : ""}`
    ],
    ["Tracking", method.item.itemTrackingType]
  ];
  if (parent) rows.push(["Goes into", parent]);
  if (serials.length)
    rows.push([
      serials.length === 1
        ? "Serial number"
        : `Serial numbers (${serials.length})`,
      serials
        .map(
          (u: Any) =>
            `${u.readableId}${u.status !== "Available" ? ` (${u.status})` : ""}`
        )
        .join(", ")
    ]);
  return (
    <View
      style={{
        borderWidth: 0.75,
        borderColor: C.line,
        borderRadius: 4,
        padding: 6,
        marginBottom: 4
      }}
    >
      <KV rows={rows} columns={2} />
      {method.item.itemTrackingType === "Serial" && !serials.length ? (
        <View
          style={{ flexDirection: "row", alignItems: "flex-end", marginTop: 2 }}
        >
          <Text style={{ fontSize: 7.5, color: C.muted, marginRight: 4 }}>
            Serial number
          </Text>
          <View style={{ width: 160 }}>
            <WriteIn />
          </View>
        </View>
      ) : null}
      {Object.keys(config).length ? (
        <View style={{ marginTop: 4 }}>
          <Text
            style={{
              fontSize: 7,
              fontWeight: 700,
              color: C.muted,
              marginBottom: 2
            }}
          >
            CONFIGURATION
          </Text>
          <KV
            rows={Object.entries(config).map(([k, v]) => [
              k.replace(/_/g, " "),
              String(v)
            ])}
            columns={4}
          />
        </View>
      ) : null}
    </View>
  );
}

function JobFiles({ files }: { files: Any[] }) {
  if (!files?.length) return null;
  const kb = (b: number) =>
    b >= 1024 * 1024
      ? `${round(b / 1024 / 1024, 1)} MB`
      : `${round(b / 1024, 0)} KB`;
  return (
    <View style={{ marginBottom: 4 }}>
      <Text
        style={{
          fontSize: 7,
          fontWeight: 700,
          color: C.muted,
          marginBottom: 2
        }}
      >
        {`JOB FILES IN CARBON (${files.length}, on every operation of the job; images print as a contact sheet at the end of the packet)`}
      </Text>
      <View style={{ flexDirection: "row", flexWrap: "wrap" }}>
        {files.map((f: Any) => (
          <Text
            key={f.name}
            style={{ fontSize: 6.5, width: "50%" }}
          >{`${f.name}  ${kb(f.size ?? 0)}`}</Text>
        ))}
      </View>
    </View>
  );
}

export function ProposedTravelerPDF({
  fx,
  method,
  index,
  images,
  thumbnail,
  attachments
}: {
  fx: Any;
  method: Any;
  index: number;
  images: Record<string, string>;
  thumbnail: string | null;
  attachments: {
    name: string;
    printed: boolean;
    pages?: number;
    note?: string;
  }[];
}) {
  const base = getDefaultTemplate("jobTraveler");
  const template = {
    ...base,
    blocks: base.blocks.filter((b) => b.type !== "operations")
  };
  const parent =
    index > 0
      ? `${fx.methods[index - 1].item.readableIdWithRevision} (op 20)`
      : `${fx.job.itemReadableIdWithRevision} on job ${fx.job.jobId}`;
  // The fix: each make method's page prints its own part number, not the job's top item.
  const job = {
    ...fx.job,
    itemReadableIdWithRevision: method.item.readableIdWithRevision
  };
  return (
    <TravelerShell
      fx={fx}
      job={job}
      method={method}
      template={template}
      thumbnail={thumbnail}
    >
      <MethodBanner method={method} fx={fx} parent={parent} />
      {index === 0 ? <JobFiles files={fx.jobFiles} /> : null}
      {attachments.length ? (
        <View style={{ marginBottom: 4 }}>
          <Text
            style={{
              fontSize: 7,
              fontWeight: 700,
              color: C.muted,
              marginBottom: 2
            }}
          >
            FILES IN THIS PACKET FOR THIS ITEM
          </Text>
          {attachments.map((a) => (
            <Text
              key={a.name}
              style={{ fontSize: 7.5, color: a.printed ? C.ink : C.warn }}
            >
              {a.printed
                ? `${a.name}  (${a.pages} page${a.pages === 1 ? "" : "s"}, after this traveler)`
                : `${a.name}  not printed: ${a.note}`}
            </Text>
          ))}
        </View>
      ) : null}
      {method.operations
        .slice()
        .sort((a: Any, b: Any) => a.order - b.order)
        .map((op: Any) => (
          <OperationSection
            key={op.id}
            op={op}
            materials={method.materials}
            ctx={{ fx, images, serials: method.serials }}
            mode="job"
          />
        ))}
      {(() => {
        const unlinked = method.materials.filter(
          (m: Any) =>
            !m.kitParentId &&
            !method.operations.some((o: Any) => o.id === m.jobOperationId)
        );
        return unlinked.length ? (
          <>
            <SectionTitle mt={12}>
              Materials not linked to an operation
            </SectionTitle>
            <MaterialsTable
              materials={unlinked}
              all={method.materials}
              mode="job"
            />
          </>
        ) : null;
      })()}
      <SignOff
        labels={["First article sign-off / date", "Final release / date"]}
      />
    </TravelerShell>
  );
}

function TravelerShell({
  fx,
  job,
  method,
  template,
  thumbnail,
  children
}: {
  fx: Any;
  job: Any;
  method: Any;
  template: Any;
  thumbnail: string | null;
  children: ReactNode;
}) {
  // Reuses today's header and job details blocks through JobTravelerPDF's page body.
  const resolved = resolveTemplate("jobTraveler", template);
  const vars = documentValues(resolved.settings.valueEdits).document(
    buildJobTravelerVars({
      job,
      item: method.item,
      customer: fx.customer,
      company: fx.company,
      jobOperations: method.operations,
      batchNumber: undefined,
      methodRevision: String(method.makeMethod.version),
      locale: "en-US"
    } as never)
  );
  const chrome = documentChrome({
    texts: jobTravelerTexts.document,
    template: resolved,
    vars,
    sections: {}
  });
  return (
    <DocumentPage
      chrome={chrome}
      template={resolved}
      keywords="job traveler"
      footerDocumentId={`${fx.job.jobId} · ${method.item.readableIdWithRevision} · printed ${PRINTED_AT}`}
    >
      <JobTravelerPageContent
        company={fx.company}
        job={job}
        jobOperations={method.operations}
        customer={fx.customer}
        item={method.item}
        batchNumber={undefined}
        locale="en-US"
        thumbnail={thumbnail}
        includeMaterials={false}
        includeOperations={false}
        methodRevision={String(method.makeMethod.version)}
        template={template}
        sections={{}}
      />
      {children}
    </DocumentPage>
  );
}

// ---------- item instructions export (ENG-492) ----------

export function ItemInstructionsPDF({
  fx,
  images,
  thumbnails,
  exportedAt,
  attachments
}: {
  fx: Any;
  images: Record<string, string>;
  thumbnails: Record<string, string | null>;
  exportedAt: string;
  attachments: Record<
    string,
    { name: string; printed: boolean; pages?: number; note?: string }[]
  >;
}) {
  const top = fx.methods[0];
  return (
    <Document
      title={`Manufacturing instructions ${top.item.readableIdWithRevision}`}
      author="Carbon"
    >
      {fx.methods.map((method: Any, index: number) => (
        <Page
          key={method.key}
          size="A4"
          style={{
            padding: "24px 36px 44px 36px",
            fontFamily: FONT,
            color: C.ink
          }}
        >
          <View
            fixed
            style={{
              position: "absolute",
              bottom: 18,
              left: 36,
              right: 36,
              flexDirection: "row",
              justifyContent: "space-between"
            }}
          >
            <Text
              style={{ fontSize: 7, color: C.muted, flex: 1, paddingRight: 12 }}
            >{`${top.item.readableIdWithRevision} manufacturing instructions · exported ${exportedAt} · uncontrolled when printed: check Carbon for the current version`}</Text>
            <Text
              style={{
                fontSize: 7,
                color: C.muted,
                width: 60,
                textAlign: "right"
              }}
              render={({ pageNumber, totalPages }) =>
                `Page ${pageNumber} of ${totalPages}`
              }
            />
          </View>
          <View
            style={{
              flexDirection: "row",
              justifyContent: "space-between",
              borderBottomWidth: 0.75,
              borderColor: C.line,
              paddingBottom: 6,
              marginBottom: 8
            }}
          >
            <View>
              <Text style={{ fontSize: 9, fontWeight: 700 }}>
                {fx.company.name}
              </Text>
              <Text style={{ fontSize: 8 }}>{fx.company.addressLine1}</Text>
              <Text
                style={{ fontSize: 8 }}
              >{`${fx.company.city}, ${fx.company.stateProvince} ${fx.company.postalCode}`}</Text>
            </View>
            <View style={{ alignItems: "flex-end" }}>
              <Text style={{ fontSize: 16, fontWeight: 700 }}>
                Manufacturing Instructions
              </Text>
              <Text style={{ fontSize: 9, fontWeight: 700 }}>
                {method.item.readableIdWithRevision}
              </Text>
              <Text style={{ fontSize: 8, color: C.muted }}>
                {index === 0
                  ? "Top item"
                  : `Make to order child of ${top.item.readableIdWithRevision}`}
              </Text>
            </View>
          </View>
          <View style={{ flexDirection: "row", marginBottom: 6 }}>
            <View style={{ flex: 1 }}>
              <KV
                columns={2}
                rows={[
                  ["Item", method.item.readableId],
                  ["Revision", method.item.revision],
                  ["Name", method.item.name],
                  [
                    "Method version",
                    `V${method.makeMethod.version} ${method.makeMethod.status ?? ""}`.trim()
                  ],
                  ["Tracking", method.item.itemTrackingType],
                  ["Unit", method.item.unitOfMeasureCode],
                  ["Operations", String(method.operations.length)],
                  ["Exported", exportedAt]
                ]}
              />
              {index === 0 && fx.methods.length > 1 ? (
                <Text style={{ fontSize: 7.5, color: C.muted, marginTop: 4 }}>
                  {`This export includes the make-to-order children: ${fx.methods
                    .slice(1)
                    .map((m: Any) => m.item.readableIdWithRevision)
                    .join(", ")}.`}
                </Text>
              ) : null}
            </View>
            {thumbnails[method.key] ? (
              <Image
                src={thumbnails[method.key] as string}
                style={{
                  width: 150,
                  objectFit: "contain",
                  borderWidth: 0.5,
                  borderColor: C.line,
                  borderRadius: 3
                }}
              />
            ) : null}
          </View>
          {attachments[method.key]?.length ? (
            <View style={{ marginBottom: 4 }}>
              <Text
                style={{
                  fontSize: 7,
                  fontWeight: 700,
                  color: C.muted,
                  marginBottom: 2
                }}
              >
                ITEM FILES (appended at the end of this export)
              </Text>
              {attachments[method.key].map((a) => (
                <Text
                  key={a.name}
                  style={{ fontSize: 7.5, color: a.printed ? C.ink : C.warn }}
                >
                  {a.printed
                    ? `${a.name}  (${a.pages} page${a.pages === 1 ? "" : "s"})`
                    : `${a.name}  not printed: ${a.note}`}
                </Text>
              ))}
            </View>
          ) : null}
          <SectionTitle>Bill of materials</SectionTitle>
          <MaterialsTable materials={method.materials} mode="item" />
          <SectionTitle mt={10}>Bill of process</SectionTitle>
          {method.operations
            .slice()
            .sort((a: Any, b: Any) => a.order - b.order)
            .map((op: Any) => (
              <OperationSection
                key={op.id}
                op={op}
                materials={method.materials}
                ctx={{ fx, images }}
                mode="item"
              />
            ))}
        </Page>
      ))}
    </Document>
  );
}

// ---------- packet contents page ----------

export function ContentsPDF({
  fx,
  entries,
  title
}: {
  fx: Any;
  entries: { label: string; detail: string; page: number | null }[];
  title: string;
}) {
  return (
    <Document>
      <Page
        size="A4"
        style={{ padding: "28px 36px", fontFamily: FONT, color: C.ink }}
      >
        <Text style={{ fontSize: 16, fontWeight: 700 }}>{title}</Text>
        <Text
          style={{ fontSize: 9, color: C.muted, marginBottom: 10 }}
        >{`${fx.company.name} · printed ${PRINTED_AT} · uncontrolled when printed`}</Text>
        <Table
          cols={[
            { label: "Part", width: "48%" },
            { label: "Detail", width: "40%" },
            { label: "Page", width: "12%", align: "right" }
          ]}
          rows={entries.map((e) => [
            e.label,
            e.detail,
            e.page == null ? "not printed" : String(e.page)
          ])}
          fill={(i) => (entries[i].page == null ? "#fdf2e9" : undefined)}
        />
      </Page>
    </Document>
  );
}

// ---------- stand-in drawing ----------

export function StandInDrawingPDF({ fx, image }: { fx: Any; image: string }) {
  const plan = fx.inspections.idc_DYdnbS3BqiHTokFF2YGK5t;
  return (
    <Document>
      <Page
        size="A4"
        orientation="landscape"
        style={{ padding: 20, fontFamily: FONT }}
      >
        <View
          style={{ borderWidth: 1.5, borderColor: C.ink, flex: 1, padding: 10 }}
        >
          <Text style={{ fontSize: 9, color: C.warn, marginBottom: 6 }}>
            STAND-IN for MQ9-9020-DWG-A.pdf, the drawing on the item's Files tab
            in Tallgrass. Built from the Reaper drawing spec for this sample.
          </Text>
          <View style={{ flexDirection: "row", flex: 1 }}>
            <View
              style={{
                flex: 1,
                alignItems: "center",
                justifyContent: "center"
              }}
            >
              <Image src={image} style={{ width: 420, objectFit: "contain" }} />
            </View>
            <View style={{ width: 300 }}>
              <Table
                cols={[
                  { label: "No.", width: "10%" },
                  { label: "Characteristic", width: "56%" },
                  { label: "Nominal", width: "17%", align: "right" },
                  { label: "Tol.", width: "17%", align: "right" }
                ]}
                rows={plan.features.map((f: Any, i: number) => [
                  String(i + 1),
                  f.label,
                  num(Number(f.nominalValue)),
                  `+${f.tolerancePlus}/-${f.toleranceMinus}`
                ])}
              />
            </View>
          </View>
          <View
            style={{
              flexDirection: "row",
              borderTopWidth: 1,
              borderColor: C.ink,
              paddingTop: 4
            }}
          >
            {[
              ["Part number", "MQ9-9020"],
              ["Drawing", "MQ9-9020-DWG"],
              ["Description", "Quick-access bay cover"],
              ["Material", "Carbon fiber epoxy"],
              ["Revision", "A"],
              ["Units", "mm"],
              ["Projection", "Third angle"]
            ].map(([k, v]) => (
              <View
                key={k}
                style={{
                  flex: 1,
                  borderRightWidth: 0.5,
                  borderColor: C.line,
                  paddingHorizontal: 4
                }}
              >
                <Text style={{ fontSize: 6.5, color: C.muted }}>{k}</Text>
                <Text style={{ fontSize: 8.5, fontWeight: 700 }}>{v}</Text>
              </View>
            ))}
          </View>
        </View>
      </Page>
    </Document>
  );
}

export { JobTravelerPDF };

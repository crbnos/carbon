// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Rendered only on the server (partial-id-tag-render.server.ts): the PDF
// renderer never reaches the browser bundle.
// react-doctor-disable-next-line react-doctor/prefer-dynamic-import
import { Document, Image, Page, Text, View } from "@react-pdf/renderer";
import { fitHelveticaBoldFontSize } from "../labels/label-fit";
import type { ResolvedLabelLogo } from "../labels/labelLogo";
import {
  PARTIAL_ID_TAG_LAYOUT,
  type PartialIdTagLabelItem,
  type PartialIdTagLine,
  partialIdTagLines,
  partialIdTagUrl
} from "../labels/PartialIdTagLayout";
import { generateQRCode } from "../qr/qr-code";
import { useTw } from "./blocks/tw";
import { getSafeFontFamily } from "./fonts";

/** A tag with its QR code made: the PDF renders synchronously. */
type PartialIdTagPdfLabel = PartialIdTagLabelItem & {
  /** The code that opens the tag in the MES, as a PNG data URL. */
  qrCode: string;
};

/** The tags with their QR codes, made before render. */
export async function withPartialIdTagQrCodes(
  labels: PartialIdTagLabelItem[],
  baseUrl: string
): Promise<PartialIdTagPdfLabel[]> {
  return Promise.all(
    labels.map(async (label) => ({
      ...label,
      qrCode: await generateQRCode(
        partialIdTagUrl(label, baseUrl),
        PARTIAL_ID_TAG_LAYOUT.codeSize
      )
    }))
  );
}

type PartialIdTagPDFProps = {
  labels: PartialIdTagPdfLabel[];
  logo?: ResolvedLabelLogo | null;
};

const pt = (inches: number) => inches * 72;

/**
 * The lines narrower than the space to the right margin: the job row's
 * halves, and the text column beside the QR code.
 */
const NARROW_LINE_WIDTHS: Partial<Record<string, number>> = {
  jobCaption: PARTIAL_ID_TAG_LAYOUT.halfWidth,
  job: PARTIAL_ID_TAG_LAYOUT.halfWidth,
  jobQuantityCaption: PARTIAL_ID_TAG_LAYOUT.halfWidth,
  jobQuantity: PARTIAL_ID_TAG_LAYOUT.halfWidth,
  quantityCaption: PARTIAL_ID_TAG_LAYOUT.columnWidth,
  quantity: PARTIAL_ID_TAG_LAYOUT.columnWidth,
  batch: PARTIAL_ID_TAG_LAYOUT.columnWidth
};

/**
 * A word may break before any character, drawing no hyphen: a one-line box
 * cuts a word wider than itself (a part number of "W"s) rather than letting it
 * run past the margin, which react-pdf does with a word it cannot break.
 */
function breakAnywhere(word: string): string[] {
  return [...word].flatMap((char, index) => (index > 0 ? ["", char] : [char]));
}

/**
 * Room, in ems, kept at a line's end for the ellipsis, which react-pdf
 * appends after a full line rather than in place of its last letters:
 * Helvetica's "…" is one em. Only a glyph the width table does not know (a
 * character of a fallback font) can still fill the line; the "…" then stays
 * inside the margin.
 */
const ELLIPSIS_EM = 1;

/** Whether a line prints at its own size: a fixed caption that always fits, or the quantity, which `partialIdTagTexts` fits whole. */
const keepsItsSize = (line: PartialIdTagLine) =>
  Boolean(line.box) || line.key === "quantity";

/**
 * The font a line prints at in the PDF, in inches: its size, or smaller until
 * it fits its width in Helvetica-Bold with room for the ellipsis. The texts
 * are cut by the ZPL font's estimate, narrower than Helvetica's capitals, so
 * at the ZPL's size 24 capitals would end in "…" here that the ZPL prints
 * whole.
 */
export function partialIdTagPdfFontSize(line: PartialIdTagLine): number {
  if (keepsItsSize(line)) return line.size;
  return fitHelveticaBoldFontSize(
    line.text,
    partialIdTagLineWidth(line),
    line.size,
    ELLIPSIS_EM
  );
}

/**
 * The box a line prints in, in inches: the width `partialIdTagTexts` fitted
 * it to. Every line is one line: the fit estimates the ZPL font, and a PDF
 * font a little wider (a run of "W") would otherwise wrap onto the line
 * under it.
 */
export function partialIdTagLineWidth(line: PartialIdTagLine): number {
  const layout = PARTIAL_ID_TAG_LAYOUT;
  return (
    line.box?.width ??
    NARROW_LINE_WIDTHS[line.key] ??
    layout.width - layout.margin - line.x
  );
}

/**
 * One 4" x 6" tag per page, each line where the ZPL prints it, so a PDF sent
 * to a thermal printer's driver prints the same tag. Uses no hook, so a
 * server can call it as a function.
 */
const PartialIdTagPDF = ({ labels, logo }: PartialIdTagPDFProps) => (
  <Document>
    {labels.map((label, index) => (
      <PartialIdTagPage
        // A one-off render that never reorders: the label's id leads the key.
        // react-doctor-disable-next-line react-doctor/no-array-index-as-key
        key={`${label.id}-${index}`}
        label={label}
        logo={logo}
      />
    ))}
  </Document>
);

function PartialIdTagPage({
  label,
  logo
}: {
  label: PartialIdTagPdfLabel;
  logo?: ResolvedLabelLogo | null;
}) {
  const tw = useTw();
  // Not getLabelPdfGeometry: its sizes scale from a 2" x 1" label, and the
  // ZPL places this tag's lines at these inches; one layout keeps both alike.
  const layout = PARTIAL_ID_TAG_LAYOUT;
  const logoSrc = logo?.mono ?? logo?.color ?? null;
  const regular = getSafeFontFamily("Helvetica");
  // A PDF built-in names its bold face as a family of its own, and ignores
  // fontWeight; the stack's fallbacks keep the weight.
  const bold = ["Helvetica-Bold", ...regular.slice(1)];

  return (
    <Page size={[pt(layout.width), pt(layout.height)]}>
      {logoSrc ? (
        <Image
          src={logoSrc}
          style={{
            ...tw("absolute"),
            left: pt(layout.margin),
            top: pt(layout.titleY),
            height: pt(layout.logoHeight),
            maxWidth: pt(layout.logoWidth),
            objectFit: "contain"
          }}
        />
      ) : null}
      <Image
        src={label.qrCode}
        style={{
          ...tw("absolute"),
          left: pt(layout.codeX),
          top: pt(layout.codeY),
          width: pt(layout.codeSize),
          height: pt(layout.codeSize)
        }}
      />
      <View
        style={{
          ...tw("absolute bg-black"),
          left: pt(layout.margin),
          top: pt(layout.barY),
          width: pt(layout.fullWidth),
          height: pt(layout.barHeight)
        }}
      />
      {partialIdTagLines(label).map((line) => {
        const size = partialIdTagPdfFontSize(line);
        return (
          <Text
            key={line.key}
            hyphenationCallback={breakAnywhere}
            style={{
              ...tw(line.inverse ? "absolute text-white" : "absolute"),
              left: pt(line.x),
              top: pt(line.y),
              width: pt(partialIdTagLineWidth(line)),
              paddingRight: keepsItsSize(line) ? 0 : pt(ELLIPSIS_EM * size),
              maxLines: 1,
              textOverflow: "ellipsis",
              textAlign: line.box?.align,
              fontSize: pt(size),
              fontFamily: line.bold ? bold : regular,
              fontWeight: line.bold ? "bold" : "normal"
            }}
          >
            {line.text}
          </Text>
        );
      })}
    </Page>
  );
}

export default PartialIdTagPDF;

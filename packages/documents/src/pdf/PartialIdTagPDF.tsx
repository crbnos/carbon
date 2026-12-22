// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Document, Image, Page, Text, View } from "@react-pdf/renderer";
import type { ResolvedLabelLogo } from "../labels/labelLogo";
import { generateQRCode } from "../qr/qr-code";
import {
  PARTIAL_ID_TAG_LAYOUT,
  type PartialIdTagLabelItem,
  partialIdTagLines,
  partialIdTagUrl
} from "../zpl/PartialIdTagZPL";
import { useTw } from "./blocks/tw";
import { getSafeFontFamily } from "./fonts";

/** A tag with its QR code made: the PDF renders synchronously. */
export type PartialIdTagPdfLabel = PartialIdTagLabelItem & {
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
 * One 4" x 6" tag per page, each line where the ZPL prints it, so a PDF sent
 * to a thermal printer's driver prints the same tag. Uses no hook, so a
 * server can call it as a function.
 */
const PartialIdTagPDF = ({ labels, logo }: PartialIdTagPDFProps) => (
  <Document>
    {labels.map((label, index) => (
      <PartialIdTagPage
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
      {partialIdTagLines(label).map((line) => (
        <Text
          key={line.key}
          style={{
            ...tw(line.inverse ? "absolute text-white" : "absolute"),
            left: pt(line.x),
            top: pt(line.y),
            width: line.box ? pt(line.box.width) : undefined,
            textAlign: line.box?.align,
            fontSize: pt(line.size),
            fontFamily: line.bold ? bold : regular,
            fontWeight: line.bold ? "bold" : "normal"
          }}
        >
          {line.text}
        </Text>
      ))}
    </Page>
  );
}

export default PartialIdTagPDF;

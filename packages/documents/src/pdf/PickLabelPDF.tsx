// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { PickLabelData } from "@carbon/database/pick-labels";
import type { LabelSize } from "@carbon/utils/labels";
import { Document, Image, Page, Text } from "@react-pdf/renderer";
import {
  getPickLabelLayout,
  type PickLabelLayout,
  type PickLabelSettings
} from "../labels/PickLabelLayout";
import { generateQRCode } from "../qr/qr-code";
import { breakIdWord } from "./blocks/itemText";
import { getSafeFontFamily } from "./fonts";

/** One pick label's page: its layout, and its QR code drawn as a data URL. */
export type PickLabelPage = {
  pickingListLineId: string;
  layout: PickLabelLayout;
  /** Null when the label has no code: its line has no operation. */
  qrCode: string | null;
};

/**
 * The pages of a pick label PDF, one per label, laid out at `labelSize` with
 * each QR code drawn first: react-pdf renders its tree synchronously.
 */
export async function getPickLabelPages(
  labels: PickLabelData[],
  labelSize: LabelSize,
  settings: PickLabelSettings
): Promise<PickLabelPage[]> {
  return Promise.all(
    labels.map(async (label) => {
      const layout = getPickLabelLayout(label, labelSize, settings);
      return {
        pickingListLineId: label.pickingListLineId,
        layout,
        qrCode: layout.code
          ? await generateQRCode(layout.code.url, layout.code.size)
          : null
      };
    })
  );
}

interface PickLabelPDFProps {
  /** From `getPickLabelPages`, at this `labelSize`. */
  pages: PickLabelPage[];
  /** The label's size: one label per page, at this size. */
  labelSize: LabelSize;
}

const MUTED_GREY = "#7d7d7d";

/**
 * One pick label per page, exactly the label's size, drawn from the layout the
 * ZPL draws too, so a PDF to a thermal printer's driver prints the same label.
 * Each line stays on one line inside its column and ends in an ellipsis when
 * its letters are wider than the layout allowed for.
 */
const PickLabelPDF = ({ pages, labelSize }: PickLabelPDFProps) => {
  const pt = (inches: number) => inches * 72;
  // A bundled font first: react-pdf falls back only from a font that lacks a
  // glyph, and the built-in Helvetica claims ł and ś and prints others.
  const fontFamily = getSafeFontFamily("Inter");

  return (
    <Document>
      {pages.map(({ pickingListLineId, layout, qrCode }) => (
        <Page
          key={pickingListLineId}
          size={[pt(labelSize.width), pt(labelSize.height)]}
        >
          {layout.lines.map((line) => (
            <Text
              key={line.key}
              // A long word breaks inside itself, with no drawn hyphen, so a
              // word wider than the column still wraps and maxLines cuts it
              // with the ellipsis.
              hyphenationCallback={breakIdWord}
              style={{
                position: "absolute",
                left: pt(layout.margin),
                top: pt(line.y),
                width: pt(line.width),
                maxLines: 1,
                textOverflow: "ellipsis",
                fontSize: pt(line.size),
                fontFamily,
                fontWeight: line.bold ? "bold" : "normal",
                color: line.muted ? MUTED_GREY : undefined
              }}
            >
              {line.text}
            </Text>
          ))}
          {layout.code && qrCode ? (
            <Image
              src={qrCode}
              style={{
                position: "absolute",
                left: pt(layout.code.x),
                top: pt(layout.code.y),
                width: pt(layout.code.size),
                height: pt(layout.code.size)
              }}
            />
          ) : null}
        </Page>
      ))}
    </Document>
  );
};

export default PickLabelPDF;

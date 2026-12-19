// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { PickLabel } from "@carbon/database/pick-labels";
import type { LabelSize } from "@carbon/utils/labels";
import { Document, Image, Page, Text } from "@react-pdf/renderer";
import { generateQRCode } from "../qr/qr-code";
import type { DocumentFormats } from "../utils/formats";
import { getPickLabelLayout } from "../zpl/PickLabelZPL";
import { getSafeFontFamily } from "./fonts";

interface PickLabelPDFProps {
  labels: PickLabel[];
  /** The MES base URL the QR code opens the operation in. */
  mesUrl: string;
  /** The label's size: one label per page, at this size. */
  labelSize: LabelSize;
  /** The company's formats, for the due date and the quantities. */
  formats: DocumentFormats;
}

/** Every character of a word is a place the line may break. */
const breakAnywhere = (word: string) => [...word];

/**
 * One pick label per page, exactly the label's size, laid out by
 * `getPickLabelLayout` like the ZPL, so a PDF to a thermal printer's driver
 * prints the same label. Each line stays on one line inside its column and
 * ends in an ellipsis when its letters are wider than the layout allowed for.
 */
const PickLabelPDF = ({
  labels,
  mesUrl,
  labelSize,
  formats
}: PickLabelPDFProps) => {
  const pt = (inches: number) => inches * 72;
  // A bundled font first: react-pdf falls back only from a font that lacks a
  // glyph, and the built-in Helvetica claims ł and ś and prints others.
  const fontFamily = getSafeFontFamily("Inter");

  return (
    <Document>
      {labels.map((label) => {
        const layout = getPickLabelLayout(
          label,
          labelSize.width,
          labelSize.height,
          mesUrl,
          formats
        );

        return (
          <Page
            key={label.pickingListLineId}
            size={[pt(labelSize.width), pt(labelSize.height)]}
          >
            {layout.lines.map((line) => (
              <Text
                key={line.key}
                // A word may break anywhere, so a word wider than the column
                // still wraps, and maxLines cuts it with the ellipsis.
                hyphenationCallback={breakAnywhere}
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
                  color: line.muted ? "#7d7d7d" : undefined
                }}
              >
                {line.text}
              </Text>
            ))}
            {layout.code ? (
              <Image
                src={generateQRCode(layout.code.url, layout.code.size)}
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
        );
      })}
    </Document>
  );
};

export default PickLabelPDF;

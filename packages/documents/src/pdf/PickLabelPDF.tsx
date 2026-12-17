// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { LabelSize } from "@carbon/utils/labels";
import { Document, Image, Page, Text } from "@react-pdf/renderer";
import { generateQRCode } from "../qr/qr-code";
import { getPickLabelLayout, type PickLabelItem } from "../zpl/PickLabelZPL";

interface PickLabelPDFProps {
  labels: PickLabelItem[];
  /** The MES base URL the QR code opens the operation in. */
  mesUrl: string;
  /** The label's size: one label per page, at this size. */
  labelSize: LabelSize;
}

/**
 * One pick label per page, exactly the label's size, laid out by
 * `getPickLabelLayout` like the ZPL, so a PDF to a thermal printer's driver
 * prints the same label.
 */
const PickLabelPDF = ({ labels, mesUrl, labelSize }: PickLabelPDFProps) => {
  const pt = (inches: number) => inches * 72;

  return (
    <Document>
      {labels.map((label) => {
        const layout = getPickLabelLayout(
          label,
          labelSize.width,
          labelSize.height,
          mesUrl
        );

        return (
          <Page
            key={label.pickingListLineId}
            size={[pt(labelSize.width), pt(labelSize.height)]}
          >
            {layout.lines.map((line) => (
              <Text
                key={line.key}
                style={{
                  position: "absolute",
                  left: pt(layout.margin),
                  top: pt(line.y),
                  fontSize: pt(line.size),
                  // The built-in Helvetica has no bold weight, so
                  // fontWeight alone renders regular.
                  fontFamily: line.bold ? "Helvetica-Bold" : "Helvetica",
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

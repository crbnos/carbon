// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { LabelSize } from "@carbon/utils/labels";
import { Document, Image, Page, Text, View } from "@react-pdf/renderer";
import type { ResolvedLabelLogo } from "../labels/labelLogo";
import { generateQRCode } from "../qr/qr-code";
import {
  getPartialIdTagLayout,
  type PartialIdTagLabelItem,
  partialIdTagTexts,
  partialIdTagUrl
} from "../zpl/PartialIdTagZPL";

interface PartialIdTagPDFProps {
  labels: PartialIdTagLabelItem[];
  labelSize: LabelSize;
  baseUrl: string;
  logo?: ResolvedLabelLogo | null;
}

/**
 * One tag per page, exactly the label's size, laid out by
 * `getPartialIdTagLayout` like the ZPL, so a PDF sent to a thermal printer's
 * driver prints the same tag.
 */
const PartialIdTagPDF = ({
  labels,
  labelSize,
  baseUrl,
  logo
}: PartialIdTagPDFProps) => {
  const pt = (inches: number) => inches * 72;
  const layout = getPartialIdTagLayout(labelSize.width, labelSize.height);
  const { margin, captionSize } = layout;
  const logoSrc = logo?.mono ?? logo?.color ?? null;

  const text = (
    key: string,
    x: number,
    y: number,
    size: number,
    value: string,
    style: {
      width?: number;
      align?: "left" | "center" | "right";
      bold?: boolean;
      color?: string;
    } = {}
  ) => (
    <Text
      key={key}
      style={{
        position: "absolute",
        left: pt(x),
        top: pt(y),
        width: style.width === undefined ? undefined : pt(style.width),
        textAlign: style.align,
        fontSize: pt(size),
        fontFamily: style.bold ? "Helvetica-Bold" : "Helvetica",
        color: style.color
      }}
    >
      {value}
    </Text>
  );

  return (
    <Document>
      {labels.map((label, index) => {
        const texts = partialIdTagTexts(label, layout);
        return (
          <Page
            key={`${label.id}-${index}`}
            size={[pt(labelSize.width), pt(labelSize.height)]}
          >
            {logoSrc ? (
              <Image
                src={logoSrc}
                style={{
                  position: "absolute",
                  left: pt(margin),
                  top: pt(layout.titleY),
                  height: pt(layout.logoHeight),
                  maxWidth: pt(layout.logoWidth),
                  objectFit: "contain"
                }}
              />
            ) : null}
            {text(
              "title",
              layout.titleX,
              layout.titleY,
              layout.titleSize,
              texts.title,
              { width: layout.titleWidth, align: "right", bold: true }
            )}

            {text(
              "customerCaption",
              margin,
              layout.customerCaptionY,
              captionSize,
              "CUSTOMER"
            )}
            {text(
              "customer",
              margin,
              layout.customerY,
              layout.customerSize,
              texts.customer
            )}

            {text(
              "partCaption",
              margin,
              layout.partCaptionY,
              captionSize,
              "PART"
            )}
            {text("part", margin, layout.partY, layout.partSize, texts.part, {
              bold: true
            })}
            {texts.description.map((line, lineIndex) =>
              text(
                `description-${lineIndex}`,
                margin,
                layout.descriptionY[lineIndex]!,
                layout.descriptionSize,
                line
              )
            )}

            {text("jobCaption", margin, layout.jobCaptionY, captionSize, "JOB")}
            {text("job", margin, layout.jobY, layout.jobSize, texts.job, {
              bold: true
            })}
            {text(
              "jobQuantityCaption",
              layout.rightHalfX,
              layout.jobCaptionY,
              captionSize,
              "JOB QTY"
            )}
            {text(
              "jobQuantity",
              layout.rightHalfX,
              layout.jobY,
              layout.jobSize,
              texts.jobQuantity,
              { bold: true }
            )}

            {text(
              "quantityCaption",
              margin,
              layout.quantityCaptionY,
              captionSize,
              "QTY"
            )}
            {text(
              "quantity",
              margin,
              layout.quantityY,
              layout.quantitySize,
              texts.quantity,
              { bold: true }
            )}
            {texts.batch
              ? text(
                  "batch",
                  margin,
                  layout.batchY,
                  layout.batchSize,
                  texts.batch,
                  { bold: true }
                )
              : null}

            <Image
              src={generateQRCode(
                partialIdTagUrl(label, baseUrl),
                layout.codeSize
              )}
              style={{
                position: "absolute",
                left: pt(layout.codeX),
                top: pt(layout.codeY),
                width: pt(layout.codeSize),
                height: pt(layout.codeSize)
              }}
            />
            {text(
              "scan",
              layout.codeX,
              layout.scanY,
              captionSize,
              "Scan to open job",
              { width: layout.codeSize, align: "center" }
            )}

            <View
              style={{
                position: "absolute",
                left: pt(margin),
                top: pt(layout.barY),
                width: pt(layout.fullWidth),
                height: pt(layout.barHeight),
                backgroundColor: "#000000"
              }}
            />
            {text(
              "container",
              margin,
              layout.barTextY,
              layout.barTextSize,
              texts.container,
              {
                width: layout.fullWidth,
                align: "center",
                bold: true,
                color: "#ffffff"
              }
            )}

            {text(
              "remarksCaption",
              margin,
              layout.remarksCaptionY,
              captionSize,
              "REMARKS"
            )}
            {texts.remarks.map((line, lineIndex) =>
              text(
                `remarks-${lineIndex}`,
                margin,
                layout.remarksY[lineIndex]!,
                layout.remarksSize,
                line
              )
            )}

            {text(
              "footer",
              margin,
              layout.footerY,
              layout.footerSize,
              texts.footer
            )}
          </Page>
        );
      })}
    </Document>
  );
};

export default PartialIdTagPDF;

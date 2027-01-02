// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Body, Column, Img, Link, Preview, Row, Text } from "react-email";
import { DocumentCard, documentCardStyles } from "./components/DocumentCard";
import {
  Button,
  EmailThemeProvider,
  getEmailInlineStyles,
  getEmailThemeClasses,
  HeadStyle
} from "./components/Theme";

function lines(text: string) {
  return text
    .split(/\r\n?|\n/)
    .flatMap((line, index) => (index ? [<br key={index} />, line] : [line]));
}

type Props = {
  company: { name: string; logoLightIcon: string | null };
  quoteId: string;
  greeting: string;
  message: string;
  url: string;
  signature: string;
  fileLinks?: { filename: string; url: string }[];
  missingFiles?: string[];
};

export default function SupplierQuoteEmail({
  company,
  quoteId,
  greeting,
  message,
  url,
  signature,
  fileLinks = [],
  missingFiles = []
}: Props) {
  const theme = getEmailThemeClasses();
  const light = getEmailInlineStyles("light");
  return (
    <EmailThemeProvider
      preview={
        <Preview>{`Request for quote ${quoteId} from ${company.name}`}</Preview>
      }
      additionalHeadContent={<HeadStyle css={documentCardStyles} />}
    >
      <Body
        className={`my-auto mx-auto font-sans ${theme.body}`}
        style={light.body}
      >
        <DocumentCard>
          <div className={theme.text} style={{ color: light.text.color }}>
            <Row>
              <Column>
                {company.logoLightIcon ? (
                  <Img
                    src={company.logoLightIcon}
                    height="42"
                    alt={company.name}
                  />
                ) : (
                  <Text
                    className="text-3xl font-bold"
                    style={{ lineHeight: "1.2" }}
                  >
                    {company.name}
                  </Text>
                )}
              </Column>
              <Column className="text-right">
                <Text
                  style={{
                    margin: 0,
                    paddingLeft: "16px",
                    fontSize: "22px",
                    lineHeight: "28px"
                  }}
                >
                  Request for quote
                  <br />
                  {quoteId}
                </Text>
              </Column>
            </Row>
            <Text>{greeting}</Text>
            {message && <Text>{lines(message)}</Text>}
            <Button href={url}>Review and submit quote</Button>
            {fileLinks.length > 0 && (
              <Text>
                Files too large to attach (links valid for 7 days):
                {fileLinks.map((file) => (
                  <span key={file.url}>
                    <br />
                    <Link className={theme.link} href={file.url}>
                      {file.filename}
                    </Link>
                  </span>
                ))}
              </Text>
            )}
            {missingFiles.length > 0 && (
              <Text>
                These files could not be included; reply to ask for them:{" "}
                {missingFiles.join(", ")}
              </Text>
            )}
            <Text>{lines(signature)}</Text>
            <Text
              className={theme.mutedText}
              style={{ fontSize: 12, wordBreak: "break-all" }}
            >
              Or open this link in your browser:
              <br />
              <Link className={theme.link} href={url}>
                {url}
              </Link>
            </Text>
          </div>
        </DocumentCard>
      </Body>
    </EmailThemeProvider>
  );
}

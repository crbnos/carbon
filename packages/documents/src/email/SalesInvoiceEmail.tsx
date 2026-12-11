// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Body, Container, Heading, Preview, Section, Text } from "react-email";
import type { SalesInvoiceEmailSummary } from "../pdf/salesInvoiceSummary";
import type { Email } from "../types";
import { Logo } from "./components/Logo";
import { notificationStyles } from "./components/notificationStyles";
import {
  EmailThemeProvider,
  getEmailThemeClasses,
  HeadStyle
} from "./components/Theme";

interface SalesInvoiceEmailProps extends Email {
  /** The strings the attached PDF prints, after its document edits. */
  summary: SalesInvoiceEmailSummary;
}

/**
 * A sales invoice, sent to the customer's contact with the invoice PDF
 * attached. There is no link: the customer has no URL to open, so they answer
 * by replying.
 */
const SalesInvoiceEmail = ({
  company,
  recipient,
  sender,
  summary
}: SalesInvoiceEmailProps) => {
  const themeClasses = getEmailThemeClasses();
  const details = [
    { label: "Invoice", value: summary.invoiceNumber },
    { label: "Invoice Date", value: summary.dateIssued },
    { label: "Due Date", value: summary.dateDue },
    { label: "Payment Terms", value: summary.paymentTerms },
    { label: `Subtotal (${summary.currency})`, value: summary.subtotal },
    { label: `Discount (${summary.currency})`, value: summary.discount },
    { label: `Add-ons (${summary.currency})`, value: summary.addOns },
    { label: `Shipping (${summary.currency})`, value: summary.shipping },
    { label: `Tax (${summary.currency})`, value: summary.tax },
    { label: `Total (${summary.currency})`, value: summary.total }
  ].filter((detail) => detail.value !== "");

  return (
    <EmailThemeProvider
      preview={
        <Preview>{`Invoice ${summary.invoiceNumber} from ${company.name}`}</Preview>
      }
      additionalHeadContent={<HeadStyle css={notificationStyles} />}
    >
      <Body
        className={`my-auto mx-auto font-sans nf-body ${themeClasses.body}`}
      >
        <Container
          className={`my-[40px] mx-auto p-[36px] max-w-[560px] rounded-[16px] nf-card ${themeClasses.container}`}
          style={{
            borderRadius: 16,
            borderStyle: "solid",
            borderWidth: 1
          }}
        >
          <Logo />

          <Text
            className={`text-[11px] leading-[16px] uppercase text-center font-medium m-0 mt-[40px] mb-[10px] nf-eyebrow ${themeClasses.mutedText}`}
            style={{ letterSpacing: "0.14em" }}
          >
            Invoice
          </Text>

          <Heading
            className={`text-[26px] font-medium text-center tracking-tight p-0 mt-0 mb-[32px] mx-0 ${themeClasses.heading}`}
          >
            Invoice {summary.invoiceNumber}
          </Heading>

          <Section>
            {recipient.firstName && (
              <Text
                className={`text-[15px] leading-[26px] m-0 mb-[16px] ${themeClasses.text}`}
              >
                Hi {recipient.firstName},
              </Text>
            )}
            <Text
              className={`text-[15px] leading-[26px] m-0 mb-[24px] ${themeClasses.text}`}
            >
              Invoice {summary.invoiceNumber} from {company.name} is attached.
              Reply to this email with any question.
            </Text>
          </Section>

          <Section
            className="nf-callout"
            style={{
              borderColor: "#ececef",
              borderRadius: 12,
              borderStyle: "solid",
              borderWidth: 1,
              marginBottom: 28,
              padding: "18px 20px"
            }}
          >
            <table
              role="presentation"
              cellPadding={0}
              cellSpacing={0}
              width="100%"
              style={{ borderCollapse: "collapse", width: "100%" }}
            >
              {details.map((detail, index) => (
                <tr key={detail.label}>
                  <td
                    style={{
                      paddingBottom: index === details.length - 1 ? 0 : 8,
                      paddingRight: 12,
                      verticalAlign: "top",
                      whiteSpace: "nowrap"
                    }}
                  >
                    <Text
                      className={`text-[13px] leading-[20px] m-0 nf-fallback ${themeClasses.mutedText}`}
                    >
                      {detail.label}
                    </Text>
                  </td>
                  <td
                    style={{
                      paddingBottom: index === details.length - 1 ? 0 : 8,
                      textAlign: "right",
                      verticalAlign: "top"
                    }}
                  >
                    <Text
                      className={`text-[13px] leading-[20px] m-0 font-medium ${themeClasses.text}`}
                    >
                      {detail.value}
                    </Text>
                  </td>
                </tr>
              ))}
            </table>
          </Section>

          {sender.firstName && (
            <Text
              className={`text-[15px] leading-[26px] m-0 ${themeClasses.text}`}
            >
              {sender.firstName}
            </Text>
          )}
        </Container>
      </Body>
    </EmailThemeProvider>
  );
};

export default SalesInvoiceEmail;

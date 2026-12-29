// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  calleeName,
  memberName,
  type Node,
  type NodeOf,
  type Rule,
  stringValue
} from "../syntax.ts";

/** Each sender, the files that may reach it, and what the rest use. */
const senders = {
  mailLibrary: {
    files: [
      "packages/lib/src/email.server.ts",
      "packages/lib/src/resend.server.ts",
      // Verifies SMTP credentials when they are saved; sends nothing.
      "packages/ee/src/email/hooks.server.ts"
    ],
    message:
      "Only @carbon/lib reaches a mail library. Send company mail with sendCompanyEmail or the carbon/send-email event"
  },
  transport: {
    files: [
      "packages/lib/src/email.server.ts",
      "packages/jobs/src/email/company-email.ts",
      "packages/jobs/src/email/gmail.ts"
    ],
    message:
      "Send company mail with sendCompanyEmail: it applies the sandbox gate (filterOutbound)"
  },
  carbonMail: {
    files: [
      // Carbon's own mail to Carbon users: sign-in codes, onboarding,
      // the changelog and the weekly digest. Never a company's customers.
      "packages/auth/src/services/verification.server.ts",
      "packages/jobs/src/email/company-email.ts",
      "packages/jobs/src/inngest/functions/scheduled/weekly.ts",
      "packages/jobs/src/inngest/functions/tasks/changelog-dispatch.ts",
      "packages/jobs/src/inngest/functions/tasks/onboard.ts"
    ],
    message:
      "sendEmail is Carbon's own mail. Send company mail with sendCompanyEmail or the carbon/send-email event"
  },
  stripeInvoice: {
    files: [
      "packages/stripe/src/connect.server.ts",
      "packages/stripe/src/send-sales-invoice.server.ts"
    ],
    message:
      "Send an invoice through Stripe with sendPostedSalesInvoiceViaStripe: it refuses a sandbox company"
  }
};

const transports = new Set([
  "deliverEmail",
  "createSmtpTransport",
  "sendViaGmail"
]);

const isMailLibrary = (source: string | undefined) =>
  source === "nodemailer" || source === "resend";
const isCarbonMail = (source: string | undefined) =>
  source === "@carbon/lib/email.server";

/** An import that names `sendEmail`, or takes the whole module that holds it. */
const reachesSendEmail = ({ specifiers }: NodeOf<"ImportDeclaration">) =>
  specifiers.some(
    (specifier) =>
      specifier.type === "ImportNamespaceSpecifier" ||
      (specifier.type === "ImportSpecifier" &&
        specifier.imported.type === "Identifier" &&
        specifier.imported.name === "sendEmail")
  );

/** `x.invoices.send(…)` and `x.invoices.sendInvoice(…)` */
const sendsStripeInvoice = ({ callee }: NodeOf<"CallExpression">) =>
  callee.type === "MemberExpression" &&
  /^send(?:Invoice)?$/.test(memberName(callee) ?? "") &&
  memberName(callee.object) === "invoices";

/**
 * A sandbox company holds a copy of live customers. Its mail must reach only
 * its own people, so every message to an outside address passes one gate,
 * `filterOutbound` (packages/jobs/src/email/outbound.ts), inside
 * `sendCompanyEmail`, the Stripe send and the workflow Gmail step. A sandbox
 * once emailed restored invoices to real customers because a job sent mail on a
 * path that checked nothing. This rule keeps the senders where the gate sees
 * them: a new sender fails here instead of mailing a customer. See
 * `packages/jobs/AGENTS.md`.
 */
export const outboundMailThroughGate: Rule = {
  create(context) {
    const report = (node: Node, sender: keyof typeof senders) => {
      const { files, message } = senders[sender];
      if (files.some((file) => context.filename.endsWith(`/${file}`))) return;
      context.report({ node, message });
    };
    return {
      ImportDeclaration(node) {
        const source = stringValue(node.source);
        if (isMailLibrary(source)) report(node, "mailLibrary");
        if (isCarbonMail(source) && reachesSendEmail(node))
          report(node, "carbonMail");
      },
      ImportExpression(node) {
        const source = stringValue(node.source);
        if (isMailLibrary(source)) report(node, "mailLibrary");
        if (isCarbonMail(source)) report(node, "carbonMail");
      },
      CallExpression(node) {
        const name = calleeName(node) ?? "";
        if (transports.has(name)) report(node, "transport");
        if (name === "createAndSendConnectInvoice" || sendsStripeInvoice(node))
          report(node, "stripeInvoice");
      }
    };
  }
};

// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { defineCheck } from "../../check";
import { matchViolations } from "../../sources/matches";
import { loadTypescriptFiles } from "../../sources/typescript";

// A sandbox company holds a copy of live customers. Its mail must reach only
// its own people, so every message to an outside address passes one gate,
// `filterOutbound` (packages/jobs/src/email/outbound.ts), inside
// `sendCompanyEmail`, the Stripe send and the workflow Gmail step. A sandbox
// once emailed restored invoices to real customers because a job sent mail
// on a path that checked nothing. This check keeps the senders where the gate
// sees them: a new sender fails here instead of mailing a customer.
export const outboundMailThroughGate = defineCheck({
  files: (root) =>
    loadTypescriptFiles(root, [
      "apps/erp/app",
      "apps/mes/app",
      "packages/api/src",
      "packages/auth/src",
      "packages/ee/src",
      "packages/jobs/src",
      "packages/lib/src",
      "packages/notifications/src",
      "packages/stripe/src"
    ]),
  id: "outbound-mail-through-gate",
  description:
    "Send company mail through sendCompanyEmail and Stripe invoices through sendPostedSalesInvoiceViaStripe",
  provenance: {
    deprecates:
      "a mail transport, sendEmail or a Stripe invoice send called from a new file",
    replacedBy:
      "sendCompanyEmail (@carbon/jobs), or the carbon/send-email event; sendPostedSalesInvoiceViaStripe",
    since: "2026-12-14",
    guards: {
      rule: "packages/jobs/AGENTS.md",
      reason:
        "a sender outside the gate mails a sandbox company's restored customers"
    }
  },
  rule() {
    // Where each sender may be called, beside the file that defines it.
    const allowed: { pattern: RegExp; files: string[]; message: string }[] = [
      {
        pattern:
          /from\s*["'](nodemailer|resend)["']|import\(\s*["'](nodemailer|resend)["']\s*\)/g,
        files: [
          "packages/lib/src/email.server.ts",
          "packages/lib/src/resend.server.ts",
          // Verifies SMTP credentials when they are saved; sends nothing.
          "packages/ee/src/email/hooks.server.ts"
        ],
        message:
          "Only @carbon/lib reaches a mail library. Send company mail with sendCompanyEmail or the carbon/send-email event"
      },
      {
        pattern: /\b(deliverEmail|createSmtpTransport|sendViaGmail)\s*\(/g,
        files: [
          "packages/lib/src/email.server.ts",
          "packages/jobs/src/email/company-email.ts",
          "packages/jobs/src/email/gmail.ts"
        ],
        message:
          "Send company mail with sendCompanyEmail: it applies the sandbox gate (filterOutbound)"
      },
      {
        // A named import, and the forms that reach `sendEmail` without naming
        // it: a namespace import, or a dynamic import of the module.
        pattern:
          /import\s*\{[^}]*\bsendEmail\b[^}]*\}\s*from\s*["']@carbon\/lib\/email\.server["']|import\s*\*\s*as\s+\w+\s+from\s*["']@carbon\/lib\/email\.server["']|import\(\s*["']@carbon\/lib\/email\.server["']\s*\)/g,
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
      {
        pattern:
          /\.invoices\.send(Invoice)?\s*\(|\bcreateAndSendConnectInvoice\s*\(/g,
        files: [
          "packages/stripe/src/connect.server.ts",
          "packages/stripe/src/send-sales-invoice.server.ts"
        ],
        message:
          "Send an invoice through Stripe with sendPostedSalesInvoiceViaStripe: it refuses a sandbox company"
      }
    ];
    return (file, contents) =>
      allowed.flatMap(({ pattern, files, message }) =>
        files.includes(file)
          ? []
          : matchViolations(file, contents, pattern, (match) => ({
              snippet: match[0],
              message
            }))
      );
  }
});

// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { outboundMailThroughGate } from "./outbound-mail-through-gate";

describe("outboundMailThroughGate", () => {
  const scan = (file: string, contents: string) =>
    outboundMailThroughGate
      .scan(file, contents)
      .map((violation) => violation.snippet);

  it("outbound-mail-through-gate flags reaching sendEmail through a namespace or a dynamic import", () => {
    expect(
      scan(
        "packages/jobs/src/inngest/functions/tasks/remind.ts",
        `import * as mail from "@carbon/lib/email.server";
const { sendEmail } = await import("@carbon/lib/email.server");`
      )
    ).toEqual([
      'import * as mail from "@carbon/lib/email.server"',
      'import("@carbon/lib/email.server")'
    ]);
  });

  it("outbound-mail-through-gate flags a new file that sends mail around the gate", () => {
    expect(
      scan(
        "packages/jobs/src/inngest/functions/tasks/remind.ts",
        `import nodemailer from "nodemailer";
import { sendEmail } from "@carbon/lib/email.server";
await deliverEmail(createSmtpTransport(config), payload);
await sendViaGmail(client, companyId, connectionId, name, message);`
      )
    ).toEqual([
      'from "nodemailer"',
      "deliverEmail(",
      "createSmtpTransport(",
      "sendViaGmail(",
      'import { sendEmail } from "@carbon/lib/email.server"'
    ]);
  });

  it("outbound-mail-through-gate flags a Stripe invoice sent outside the guarded function", () => {
    expect(
      scan(
        "apps/erp/app/modules/invoicing/invoicing.service.ts",
        `await stripe.invoices.sendInvoice(id, {}, options);
await createAndSendConnectInvoice(args);`
      )
    ).toEqual([".invoices.sendInvoice(", "createAndSendConnectInvoice("]);
  });

  it("accepts the senders in the files that apply the gate", () => {
    expect(
      scan(
        "packages/jobs/src/email/company-email.ts",
        `import { sendEmail } from "@carbon/lib/email.server";
return deliverEmail(createSmtpTransport(transport), message);`
      )
    ).toEqual([]);
    expect(
      scan(
        "packages/stripe/src/connect.server.ts",
        "await stripe.invoices.sendInvoice(id, {}, options);"
      )
    ).toEqual([]);
  });

  it("accepts company mail sent through sendCompanyEmail or the send-email event", () => {
    expect(
      scan(
        "apps/erp/app/modules/sales/sales.service.ts",
        `await trigger("send-email", { document: true, to, subject, companyId });
await sendCompanyEmail(client, companyId, { to, subject });`
      )
    ).toEqual([]);
  });
});

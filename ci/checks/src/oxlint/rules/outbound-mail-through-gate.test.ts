// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { snippets } from "../findings";
import { outboundMailThroughGate } from "./outbound-mail-through-gate";

const remind = "packages/jobs/src/inngest/functions/tasks/remind.ts";

describe("outbound-mail-through-gate", () => {
  it("flags sendEmail reached by name, through a namespace or a dynamic import", () => {
    expect(
      snippets(
        outboundMailThroughGate,
        `import { sendEmail } from "@carbon/lib/email.server";
import * as mail from "@carbon/lib/email.server";
const lazy = await import("@carbon/lib/email.server");`,
        remind
      )
    ).toEqual([
      'import { sendEmail } from "@carbon/lib/email.server";',
      'import * as mail from "@carbon/lib/email.server";',
      'import("@carbon/lib/email.server")'
    ]);
  });

  it("flags a new file that sends mail around the gate", () => {
    expect(
      snippets(
        outboundMailThroughGate,
        `import nodemailer from "nodemailer";
await deliverEmail(transport, payload);
const transport = createSmtpTransport(config);
await sendViaGmail(client, companyId, connectionId, name, message);`,
        remind
      )
    ).toEqual([
      'import nodemailer from "nodemailer";',
      "deliverEmail(transport, payload)",
      "createSmtpTransport(config)",
      "sendViaGmail(client, companyId, connectionId, name, message)"
    ]);
  });

  it("flags a Stripe invoice sent outside the guarded function", () => {
    expect(
      snippets(
        outboundMailThroughGate,
        `await stripe.invoices.sendInvoice(id, {}, options);
await createAndSendConnectInvoice(args);`,
        "apps/erp/app/modules/invoicing/invoicing.service.ts"
      )
    ).toEqual([
      "stripe.invoices.sendInvoice(id, {}, options)",
      "createAndSendConnectInvoice(args)"
    ]);
  });

  it("accepts the senders in the files that apply the gate", () => {
    expect(
      snippets(
        outboundMailThroughGate,
        `import { sendEmail } from "@carbon/lib/email.server";
await deliverEmail(transport, message);`,
        "packages/jobs/src/email/company-email.ts"
      )
    ).toEqual([]);
    expect(
      snippets(
        outboundMailThroughGate,
        "await stripe.invoices.sendInvoice(id, {}, options);",
        "packages/stripe/src/connect.server.ts"
      )
    ).toEqual([]);
  });

  it("accepts company mail sent through sendCompanyEmail or the send-email event", () => {
    expect(
      snippets(
        outboundMailThroughGate,
        `import type { EmailMessage } from "@carbon/lib/email.server";
await trigger("send-email", { document: true, to, subject, companyId });
await sendCompanyEmail(client, companyId, { to, subject });`,
        "apps/erp/app/modules/sales/sales.service.ts"
      )
    ).toEqual([]);
  });
});

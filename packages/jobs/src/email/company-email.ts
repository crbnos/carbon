// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "@carbon/database";
// Deep subpaths, not the `@carbon/ee` barrel: it validates the server env at
// import, which every job test importing this module would then need.
import { getCompanySandbox } from "@carbon/database/sandbox";
import {
  companyMailRoute,
  companyTransport,
  Email,
  picksCredentialFreeEmail,
  sharedMailHeaders
} from "@carbon/ee/email/delivery";
import { resolveIntegrationSecrets } from "@carbon/ee/integrations/secrets";
import { internalSupabaseUrl } from "@carbon/env";
import {
  createSmtpTransport,
  DEFAULT_FROM,
  deliverEmail,
  SERVER_MAIL_CONFIGURED,
  type SendEmailPayload,
  type SendEmailResult,
  sendEmail,
  withDeliverableRecipients
} from "@carbon/lib/email.server";
import { getLogger } from "@carbon/logger";
import type { SupabaseClient } from "@supabase/supabase-js";
import { GmailSendingLimitError, sendViaGmail } from "./gmail";
import {
  addressList,
  filterOutbound,
  SANDBOX_SUBJECT_PREFIX
} from "./outbound";

const log = getLogger("jobs", "company-email");

export type CompanyEmailPayload = Omit<SendEmailPayload, "from"> & {
  /** A quote, order, invoice, PO or RFQ: on server mail, From carries the company name. */
  document?: boolean;
};

export type CompanyEmailResult = SendEmailResult & {
  /**
   * Set when the company is a sandbox: who the message went to, and the
   * outside addresses the gate removed. `deliveredTo` is empty when nobody was
   * left, and then nothing was sent.
   */
  sandbox?: { deliveredTo: string[]; removed: string[] };
};

/**
 * Sends one email for a company the way its Email settings say: its own
 * Resend account, SMTP server or Gmail account, else this server's transport.
 * Carbon's own mail (sign-in codes, onboarding, the changelog) does not come
 * here — it calls `sendEmail` directly.
 *
 * A sandbox company's message goes only to its employees and its allowlist
 * (`filterOutbound`), with `[Sandbox]` before the subject.
 *
 * `serviceClient` must be the service role: it reads the vaulted secrets and
 * the Gmail connection's token.
 *
 * Returns `sendEmail`'s result shape: `data: null` with no error means nothing
 * was sent — no transport for it, or (with `sandbox`) nobody left to send to.
 * An installed method that cannot send returns an error; it never falls back
 * to another address.
 *
 * @throws When the company's settings or employees cannot be read. The
 *   caller's retry handles it.
 */
export async function sendCompanyEmail(
  serviceClient: SupabaseClient<Database>,
  companyId: string,
  request: CompanyEmailPayload
): Promise<CompanyEmailResult> {
  // Before any read: a message only to Console Operators sends nothing.
  const payload = withDeliverableRecipients(request);
  if (!payload) {
    log.info("Company email skipped (no deliverable recipient)", {
      companyId
    });
    return { data: null, error: null };
  }
  const { document = false, attachments, ...rest } = payload;
  // A `path` attachment is fetched by this server, not by the recipient.
  const message = {
    ...rest,
    attachments: attachments?.map((attachment) =>
      "path" in attachment
        ? { ...attachment, path: internalSupabaseUrl(attachment.path) }
        : attachment
    )
  };

  const [integration, company, sandboxRule] = await Promise.all([
    serviceClient
      .from("companyIntegration")
      .select("active, metadata, secretRef, updatedBy")
      .eq("id", Email.id)
      .eq("companyId", companyId)
      .maybeSingle(),
    serviceClient
      .from("company")
      .select("name")
      .eq("id", companyId)
      .maybeSingle(),
    getCompanySandbox(serviceClient, companyId)
  ]);
  if (integration.error) {
    log.error("Failed to read the company's Email integration", {
      companyId,
      error: integration.error
    });
    throw integration.error;
  }
  if (company.error) {
    log.error("Failed to read the company's name", {
      companyId,
      error: company.error
    });
    throw company.error;
  }
  if (sandboxRule.error) {
    log.error("Failed to read whether the company is a sandbox", {
      companyId,
      error: sandboxRule.error
    });
    throw sandboxRule.error;
  }

  const route = companyMailRoute(
    integration.data,
    SERVER_MAIL_CONFIGURED,
    document
  );
  const companyName = company.data?.name?.trim() || null;

  if (route.route === "none") {
    log.warning(
      "A document was not emailed: the company has no Email delivery",
      {
        companyId
      }
    );
    return { data: null, error: null };
  }

  if (route.route === "unusable") {
    log.error("The company's Email settings cannot send", { companyId });
    return {
      data: null,
      error: new Error(
        "The company's Email settings cannot send: pick a delivery method that is set up"
      )
    };
  }

  const deliver = async (
    outgoing: typeof message
  ): Promise<SendEmailResult> => {
    if (route.route === "shared") {
      return sendEmail({
        ...outgoing,
        ...sharedMailHeaders(
          {
            document,
            companyName,
            replyTo: outgoing.replyTo,
            companyAddress: route.delivery?.fromEmail
          },
          DEFAULT_FROM
        )
      });
    }

    const { metadata, secretRef, updatedBy } = route.integration;
    const resolved = picksCredentialFreeEmail(Email.id, metadata)
      ? metadata
      : await resolveIntegrationSecrets(
          serviceClient,
          companyId,
          Email.id,
          metadata,
          secretRef
        );
    let transport: ReturnType<typeof companyTransport>;
    try {
      transport = companyTransport(resolved);
    } catch (error) {
      // Incomplete saved settings (a missing key): a retry fails the same way.
      log.error("The company's Email settings are incomplete", {
        companyId,
        error
      });
      return { data: null, error: error as Error };
    }
    const senderName = companyName ?? "Carbon";

    if (transport.kind === "gmail") {
      const sent = await sendViaGmail(
        serviceClient,
        companyId,
        transport.connectionId,
        senderName,
        outgoing
      );
      if (sent.error instanceof GmailSendingLimitError) {
        // Loaded here, not at the top: @carbon/kv boots the server env on import,
        // which every job test that imports this module would then need.
        const { notifyGmailSendingLimit } = await import("./sending-limit");
        await notifyGmailSendingLimit(companyId, updatedBy);
      }
      return sent;
    }
    return deliverEmail(createSmtpTransport(transport), {
      ...outgoing,
      from: { name: senderName, address: transport.fromEmail }
    });
  };

  const gate = await filterOutbound(
    serviceClient,
    companyId,
    {
      to: addressList(message.to),
      cc: addressList(message.cc),
      bcc: addressList(message.bcc)
    },
    sandboxRule.data
  );
  if (!gate.sandbox) return deliver(message);

  const { kept, removed } = gate;
  const sandbox = {
    deliveredTo: [...kept.to, ...kept.cc, ...kept.bcc],
    removed
  };
  if (kept.to.length === 0) return { data: null, error: null, sandbox };
  const sent = await deliver({
    ...message,
    to: kept.to,
    cc: kept.cc.length > 0 ? kept.cc : undefined,
    bcc: kept.bcc.length > 0 ? kept.bcc : undefined,
    subject: `${SANDBOX_SUBJECT_PREFIX}${message.subject}`
  });
  return { ...sent, sandbox };
}

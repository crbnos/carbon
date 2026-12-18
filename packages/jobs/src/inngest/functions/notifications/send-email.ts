// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { getCarbonServiceRole } from "@carbon/auth/client.server";
import { NonRetriableError } from "inngest";
import { sendCompanyEmail } from "../../../email/company-email";
import { inngest } from "../../client";
import { emailDeliveryFailure } from "./delivery-failure";

export const sendEmailFunction = inngest.createFunction(
  {
    id: "send-email",
    retries: 3,
    triggers: { event: "carbon/send-email" }
  },
  async ({ event, step, logger }) => {
    const payload = event.data;

    // The mail transport rejects recipient lists containing null/undefined
    // entries, so strip falsy values regardless of what callers pass.
    const sanitizeRecipients = (
      value: string | string[] | undefined
    ): string | string[] | undefined => {
      if (Array.isArray(value)) {
        const filtered = value.filter(
          (entry): entry is string =>
            typeof entry === "string" && entry.length > 0
        );
        return filtered.length ? filtered : undefined;
      }
      return value && typeof value === "string" ? value : undefined;
    };

    const toRecipients = sanitizeRecipients(payload.to);
    const ccRecipients = sanitizeRecipients(payload.cc);
    const bccRecipients = sanitizeRecipients(payload.bcc);

    if (!toRecipients) {
      throw new NonRetriableError(
        "send-email called without any valid `to` recipients"
      );
    }

    const result = await step.run("send-email", async () => {
      logger.info("Email Job");
      // Every company email follows the company's Email settings; `from` on
      // the event is the person replies should reach.
      const response = await sendCompanyEmail(
        getCarbonServiceRole(),
        payload.companyId,
        {
          attachments: payload.attachments,
          cc: ccRecipients,
          bcc: bccRecipients,
          document: payload.document === true,
          headers: payload.headers,
          html: payload.html,
          replyTo: payload.from || undefined,
          subject: payload.subject,
          text: payload.text,
          to: toRecipients
        }
      );
      // Retry only what provably never reached the relay; everything else is
      // terminal, because a replay of an ambiguous failure is how one click
      // becomes three copies in the customer's inbox.
      if (response.error) throw emailDeliveryFailure(response.error);
      // data is null when nothing was sent: no transport, or a sandbox
      // company with nobody of its own among the recipients.
      return response.data;
    });

    // Count the delivery for recurring notifications (result is null when
    // email is disabled). Throwing here is retry-safe: the memoized send step
    // won't re-send, and the memoized message id makes the increment idempotent.
    const tracking = payload.tracking;
    if (tracking && result) {
      await step.run("record-delivery", async () => {
        const client = getCarbonServiceRole();
        const { error } = await client.rpc("increment_notification_delivery", {
          p_company_id: payload.companyId,
          p_delivery_id: result.id,
          p_document_ids: tracking.documentIds,
          p_event: tracking.event,
          p_user_id: tracking.userId
        });
        if (error) {
          logger.error("Failed to record notification delivery", { error });
          throw error;
        }
      });
    }

    return { result, success: true };
  }
);

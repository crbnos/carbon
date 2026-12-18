// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import {
  type AttachmentDocumentEntityType,
  type AttachmentLimits,
  AttachmentSyncerBase
} from "../../../core/attachments";
import { JournalEntrySyncError } from "../../../core/posting";
import { throwXeroApiError } from "../../../core/utils";
import type { XeroProvider } from "../provider";

/** The OAuth scope Xero requires to read and add files. */
export const XERO_ATTACHMENTS_SCOPE = "accounting.attachments";

/**
 * What Xero takes on one invoice or bill: 10 files, each up to 10 MB. Seen on
 * a UK organisation: an 11th file is refused with a validation error, a file
 * just under 10 MiB with 413, and one over it drops the connection, which is
 * why the size is checked before sending.
 */
export const XERO_ATTACHMENT_LIMITS: AttachmentLimits = {
  maxFiles: 10,
  maxBytes: 10_000_000
};

/**
 * Why Xero refused a file, from its reply, or null when the reply is not
 * about the file. A refused file's validation messages sit under
 * `Elements[].ValidationErrors[]`.
 */
export function getXeroAttachmentRefusal(response: {
  code: number;
  data: unknown;
}): string | null {
  if (response.code === 413) return "Xero refused it as too large";
  if (response.code !== 400 && response.code !== 415) return null;
  const elements = (response.data as { Elements?: unknown } | null)?.Elements;
  const messages = Array.isArray(elements)
    ? elements.flatMap((element) => {
        const errors = (element as { ValidationErrors?: unknown })
          ?.ValidationErrors;
        return Array.isArray(errors)
          ? errors.flatMap((error) => {
              const message = (error as { Message?: unknown })?.Message;
              return typeof message === "string" ? [message] : [];
            })
          : [];
      })
    : [];
  return messages.length > 0
    ? messages.join(" ")
    : "Xero refused the file without saying why";
}

abstract class XeroAttachmentSyncer extends AttachmentSyncerBase {
  protected readonly ledgerName = "Xero";
  protected readonly limits = XERO_ATTACHMENT_LIMITS;

  private get xero(): XeroProvider {
    return this.provider as XeroProvider;
  }

  protected hasAttachmentPermission(): boolean | null {
    const scopes = this.xero.getGrantedScopes();
    return scopes ? scopes.includes(XERO_ATTACHMENTS_SCOPE) : null;
  }

  protected listRemoteAttachmentNames(remoteId: string): Promise<string[]> {
    return this.xero.listInvoiceAttachmentNames(remoteId);
  }

  protected async uploadAttachment(
    remoteId: string,
    file: { name: string; contentType: string; bytes: Uint8Array }
  ): Promise<string | null> {
    const response = await this.xero.uploadInvoiceAttachment(remoteId, file);
    if (!response.error) return null;

    // A grant the token could not describe, refused by Xero after the
    // provider's refresh: the same answer as a token without the scope.
    if (response.code === 401 || response.code === 403) {
      throw new JournalEntrySyncError({
        errorCode: "ATTACHMENT_SCOPE_MISSING",
        warning: true,
        message:
          "Reconnect Xero in Settings > Integrations to send files: Xero refused Carbon access to files on this connection."
      });
    }

    const refusal = getXeroAttachmentRefusal(response);
    if (refusal) return refusal;
    throwXeroApiError("upload invoice attachment", response);
  }
}

/** Sends a sales invoice's PDF to its Xero invoice. */
export class XeroInvoiceAttachmentSyncer extends XeroAttachmentSyncer {
  protected readonly documentEntityType: AttachmentDocumentEntityType =
    "invoice";
}

/** Sends a purchase invoice's files to its Xero bill. */
export class XeroBillAttachmentSyncer extends XeroAttachmentSyncer {
  protected readonly documentEntityType: AttachmentDocumentEntityType = "bill";
}

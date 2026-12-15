// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { useLingui } from "@lingui/react/macro";
import { useState } from "react";
import EmailRecipients from "./EmailRecipients";

type EmailCopyRecipientsProps = {
  type?: "employee" | "supplier" | "customer";
  /** Also offer this customer's contacts. */
  customerId?: string;
};

/**
 * The `cc` and `bcc` fields of an email, as a mail client shows them: Cc
 * always, Bcc behind a button at the end of the Cc field, so the dialog stays
 * short for the people who never use it.
 */
export default function EmailCopyRecipients({
  type = "employee",
  customerId
}: EmailCopyRecipientsProps) {
  const { t } = useLingui();
  const [showBcc, setShowBcc] = useState(false);

  return (
    <>
      <EmailRecipients
        name="cc"
        label={t`CC`}
        type={type}
        customerId={customerId}
        endAdornment={
          !showBcc && (
            <button
              type="button"
              // Stop the field's own click, which opens its suggestions.
              onClick={(e) => {
                e.preventDefault();
                e.stopPropagation();
                setShowBcc(true);
              }}
              className="self-center rounded px-1.5 text-xs font-medium text-muted-foreground transition-[color,transform] duration-150 ease-out hover:text-foreground active:scale-[0.97] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              {t`BCC`}
            </button>
          )
        }
      />
      {showBcc && (
        <div className="w-full animate-in fade-in-0 motion-safe:slide-in-from-top-1 duration-150 ease-out">
          <EmailRecipients
            name="bcc"
            label={t`BCC`}
            type={type}
            customerId={customerId}
            autoFocus
            helperText={t`They get a copy. No one else sees these addresses.`}
          />
        </div>
      )}
    </>
  );
}

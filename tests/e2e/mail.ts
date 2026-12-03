// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { expect } from "@carbon/testing/helpers";

/** A mail as its reader sees it. */
export interface Mail {
  subject: string;
  text: string;
  html: string;
}

/**
 * The newest mail to `address` whose subject matches, read from the run's
 * mailbox server (Inbucket, which `crbn test --e2e` starts and names in
 * CARBON_TEST_MAIL_URL), as its person reads their inbox. Mail is sent by a
 * background job, so it waits for it.
 */
export async function newestMail(
  address: string,
  subject: RegExp
): Promise<Mail> {
  const server = process.env.CARBON_TEST_MAIL_URL;
  if (!server)
    throw new Error(
      "CARBON_TEST_MAIL_URL is not set: run with crbn test --e2e"
    );
  // Inbucket keeps a mailbox per address's local part, less a plus alias.
  const local = (address.split("@")[0] ?? "").split("+")[0] ?? "";
  const mailbox = `${server}/api/v1/mailbox/${encodeURIComponent(local)}`;
  let id = "";
  await expect
    .poll(
      async () => {
        const response = await fetch(mailbox);
        if (!response.ok) return "";
        const list: {
          id: string;
          subject: string;
          date: string;
          to: string[];
        }[] = await response.json();
        // A plus alias shares its mailbox with the address it is made from.
        const ours = (to: string[]) =>
          to.some((name) => name.toLowerCase().includes(address.toLowerCase()));
        const found = list
          .filter((mail) => ours(mail.to) && subject.test(mail.subject))
          .toSorted((a, b) => b.date.localeCompare(a.date))[0];
        id = found?.id ?? "";
        return id;
      },
      { message: `no mail to ${address} matching ${subject}`, timeout: 90_000 }
    )
    .not.toBe("");
  const mail: { subject: string; body: { text: string; html: string } } =
    await (await fetch(`${mailbox}/${id}`)).json();
  return { subject: mail.subject, ...mail.body };
}

// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The daily job, invoice-automate and a person's Send each run on their own
// connection: two connections, or the lock is never contended.
import { waitForSendLock, withSendLock } from "@carbon/database/document-send";
import { salesInvoiceDocument } from "@carbon/database/invoice-automation";
import { testId } from "@tests/helpers/database";
import { backendPid, waitUntilBlocked } from "@tests/helpers/row-lock-race";
import { expect, test } from "@tests/helpers/test";

test("a second sender is refused while the first holds the invoice's send lock", async ({
  connect
}) => {
  const first = await connect();
  const second = await connect();
  const invoice = salesInvoiceDocument({
    companyId: testId(),
    invoiceId: "inv-1"
  });
  const inside = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  try {
    const holding = withSendLock(first, invoice, async () => {
      inside.resolve();
      await finish.promise;
      return "sent";
    });
    await inside.promise;

    let ranAgain = false;
    expect(
      await withSendLock(second, invoice, async () => {
        ranAgain = true;
        return "sent again";
      })
    ).toEqual({ locked: false });
    expect(ranAgain).toBe(false);

    // Another invoice of the company is not held up.
    expect(
      await withSendLock(
        second,
        { ...invoice, id: "inv-2" },
        async () => "other"
      )
    ).toEqual({ locked: true, result: "other" });

    finish.resolve();
    expect(await holding).toEqual({ locked: true, result: "sent" });

    // Released with the first sender's transaction.
    expect(await withSendLock(second, invoice, async () => "next")).toEqual({
      locked: true,
      result: "next"
    });
  } finally {
    // A failed assertion must not leave the first sender holding the lock.
    finish.resolve();
  }
});

test("a job's sender waits for the first sender and then runs", async ({
  connect,
  db
}) => {
  const first = await connect();
  const second = await connect();
  const [firstPid, secondPid] = await Promise.all([
    backendPid(first),
    backendPid(second)
  ]);
  const invoice = salesInvoiceDocument({
    companyId: testId(),
    invoiceId: "inv-1"
  });
  const inside = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  const order: string[] = [];
  try {
    const holding = withSendLock(first, invoice, async () => {
      inside.resolve();
      await finish.promise;
      order.push("first");
      return "sent";
    });
    await inside.promise;

    // Under the lock the job reads sentAt again, so it skips an invoice
    // the first sender sent and sends one it did not.
    const waiting = waitForSendLock(second, invoice, async () => {
      order.push("second");
      return "checked";
    });
    await waitUntilBlocked(db, firstPid, secondPid);
    expect(order).toEqual([]);

    finish.resolve();
    expect(await holding).toEqual({ locked: true, result: "sent" });
    expect(await waiting).toBe("checked");
    expect(order).toEqual(["first", "second"]);
  } finally {
    finish.resolve();
  }
});

test("a sender idle past its hold limit loses the lock to the next sender", async ({
  connect
}) => {
  const first = await connect();
  const second = await connect();
  const invoice = salesInvoiceDocument({
    companyId: testId(),
    invoiceId: "inv-1"
  });
  const inside = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  try {
    // A hung or frozen worker: its send never returns, and its connection
    // stays open.
    const holding = withSendLock(
      first,
      invoice,
      async () => {
        inside.resolve();
        await finish.promise;
        return "sent";
      },
      { holdLimit: "200ms" }
    );
    await inside.promise;

    // Postgres ends the holder's session after 200 ms, so the job gets the
    // lock well inside its own 30 s wait.
    expect(await waitForSendLock(second, invoice, async () => "next")).toBe(
      "next"
    );

    // The first send's outcome stands: only ending its transaction failed.
    finish.resolve();
    expect(await holding).toEqual({ locked: true, result: "sent" });
  } finally {
    finish.resolve();
  }
});

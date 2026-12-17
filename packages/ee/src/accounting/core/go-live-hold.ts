// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import type { AccountingEntityType } from "./types";

/**
 * Whether automatic sync holds an unlinked record back: dated before the
 * go-live date, or before its family's start. The ledger already has it
 * (booked by hand, as opening balances, or sent the old way), so creating it
 * again would count it twice. The history send lifts the go-live date only:
 * what a family sent the old way stays held. A record with no posting date is
 * not held.
 */
export function isHeldForGoLive(
  postingDate: string | null | undefined,
  context: {
    goLiveDate?: string | null;
    familyStartDate?: string | null;
    includeBeforeGoLive?: boolean;
  }
): boolean {
  if (!postingDate) return false;
  const day = postingDate.slice(0, 10);
  const before = (date: string | null | undefined) =>
    !!date && day < date.slice(0, 10);
  return (
    (!context.includeBeforeGoLive && before(context.goLiveDate)) ||
    before(context.familyStartDate)
  );
}

/**
 * Integration settings with a go-live date: the day sync is first turned on
 * when none is set. Automatic sync creates nothing dated before it, which the
 * ledger already holds (booked by hand, or as opening balances); "Send
 * history from go-live date" sends it on request. A date already set stays.
 */
export function withGoLiveDate(
  settings: Record<string, unknown>,
  today: string
): Record<string, unknown> {
  const postingSync = (settings.postingSync ?? {}) as Record<string, unknown>;
  if (
    typeof postingSync.syncFromDate === "string" &&
    postingSync.syncFromDate
  ) {
    return settings;
  }
  return { ...settings, postingSync: { ...postingSync, syncFromDate: today } };
}

/** An AR/AP or memo family of posting sync. */
export type PostingSyncFamily = "ar" | "ap" | "creditMemo" | "supplierCredit";

/** The family each synced document type belongs to. */
export const DOCUMENT_SYNC_FAMILY: Partial<
  Record<AccountingEntityType, PostingSyncFamily>
> = {
  invoice: "ar",
  bill: "ap",
  creditMemo: "creditMemo",
  supplierCredit: "supplierCredit"
};

/**
 * Stamp `today` as the start of every family whose mode changes to one that
 * sends something. A family turned on, or switched between documents and
 * journals, after go-live sends nothing dated before that day: the ledger
 * already holds it, booked by hand or the old way. Others keep their date.
 */
export function withFamilyStartDates(args: {
  previous: Record<PostingSyncFamily, string>;
  next: Record<PostingSyncFamily, string>;
  starts: Partial<Record<PostingSyncFamily, string>>;
  today: string;
}): Partial<Record<PostingSyncFamily, string>> {
  const starts = { ...args.starts };
  for (const family of Object.keys(args.next) as PostingSyncFamily[]) {
    if (
      args.next[family] !== "none" &&
      args.next[family] !== args.previous[family]
    ) {
      starts[family] = args.today;
    }
  }
  return starts;
}

/**
 * The date before which automatic sync holds back an unlinked document: the
 * later of the go-live date and its family's start. Null when neither is set.
 */
export function syncHoldDate(
  settings: {
    syncFromDate?: string | null;
    familyStartDates?: Partial<Record<PostingSyncFamily, string>>;
  },
  family: PostingSyncFamily | null | undefined
): string | null {
  const dates = [
    settings.syncFromDate?.slice(0, 10),
    family ? settings.familyStartDates?.[family]?.slice(0, 10) : undefined
  ].filter((date): date is string => Boolean(date));
  if (dates.length === 0) return null;
  return dates.reduce((latest, date) => (date > latest ? date : latest));
}

// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

//
// Each NC sent to Mount keeps its state on its mapping row. A cleared send
// problem is stored as JSON null, which is not SQL NULL: the lists that show
// and retry problems must not count it, and an NC waits for its retry time.
// A retry writes only the problem: the job may be writing the same link.
// The retry route takes the NC's id from the URL, so another company's NC
// must be out of reach.

import type { MountNcLink } from "@carbon/ee/mount";
import { getMountNcOverview, retryMountNcs } from "@carbon/ee/mount.server";
import { createMountNcSource } from "@packages/ee/src/mount/lib/nc-source";
import {
  type Company,
  createCompany,
  seedBatch,
  USER
} from "@tests/helpers/company";
import { expect, test } from "@tests/helpers/test";
import { describe } from "vitest";

const NOW = "2026-06-01T12:00:00.000Z";
const EARLIER = "2026-06-01T11:00:00.000Z";
const LATER = "2026-06-01T13:00:00.000Z";

const problem = (overrides: { retryAt?: string; final?: boolean } = {}) => ({
  reason: "Mount answered 503",
  firstAt: EARLIER,
  at: EARLIER,
  attempts: 1,
  retryAt: overrides.retryAt ?? EARLIER,
  final: overrides.final ?? false
});

describe("Mount NC links", () => {
  let f: Company;
  let g: Company;

  const typeOf = (company: Company) => `${company.prefix}-type`;

  test.beforeAll(async ({ db }) => {
    f = await createCompany(db);
    g = await createCompany(db);
    for (const company of [f, g]) {
      await seedBatch(company, async (trx) => {
        await trx
          .insertInto("nonConformanceType")
          .values({
            id: typeOf(company),
            name: typeOf(company),
            companyId: company.companyId,
            createdBy: USER
          })
          .execute();
      });
    }
  });

  async function ncWith(
    db: Parameters<typeof createMountNcSource>[0],
    key: string,
    link: MountNcLink | null,
    externalId: string | null = null,
    company: Company = f
  ) {
    const ncId = `${company.prefix}-ncr-${key}`;
    await seedBatch(company, async (trx) => {
      await trx
        .insertInto("nonConformance")
        .values({
          id: ncId,
          nonConformanceId: `${company.prefix}-NCR-${key}`.toUpperCase(),
          name: key,
          source: "Internal",
          locationId: company.locationId,
          nonConformanceTypeId: typeOf(company),
          openDate: company.today,
          status: "Registered",
          companyId: company.companyId,
          createdBy: USER
        })
        .execute();
    });
    if (link) {
      await createMountNcSource(db, company.companyId).writeLink(
        ncId,
        externalId,
        link,
        NOW
      );
    }
    return ncId;
  }

  test("an NC whose send problem was cleared is not listed as a problem", async ({
    db,
    client
  }) => {
    const cleared = await ncWith(
      db,
      "cleared",
      { sentAt: NOW, problem: null },
      "mount-cleared"
    );
    const failing = await ncWith(db, "failing", { problem: problem() });

    const overview = await getMountNcOverview(client, f.companyId);
    expect(overview.error).toBeNull();
    expect(overview.data?.problems.map((row) => row.ncId)).toEqual([failing]);

    expect(await retryMountNcs(db, f.companyId, [cleared], NOW)).toBe(0);
    expect(await retryMountNcs(db, f.companyId, null, NOW)).toBe(1);
  });

  test("an NC is sent again only once its retry time has come, and never after a final refusal", async ({
    db
  }) => {
    const fresh = await ncWith(db, "fresh", null);
    const due = await ncWith(db, "due", {
      problem: problem({ retryAt: EARLIER })
    });
    const notYet = await ncWith(db, "not-yet", {
      problem: problem({ retryAt: LATER })
    });
    const refused = await ncWith(db, "refused", {
      problem: problem({ final: true })
    });
    const sent = await ncWith(db, "sent", { sentAt: NOW }, "mount-sent");
    const mine = [fresh, due, notYet, refused, sent];

    const unsent = await createMountNcSource(db, f.companyId).listUnsent(
      "2000-01-01T00:00:00.000Z",
      NOW,
      20
    );
    expect(unsent.filter((id) => mine.includes(id)).sort()).toEqual(
      [due, fresh].sort()
    );
  });

  test("an NC raised before the loop last went on is sent only once a person sends it again", async ({
    db
  }) => {
    const untouched = await ncWith(db, "before-untouched", {
      problem: problem({ final: true })
    });
    const again = await ncWith(db, "before-again", {
      problem: problem({ final: true })
    });
    const neverTried = await ncWith(db, "before-never", null);
    const mine = [untouched, again, neverTried];

    expect(await retryMountNcs(db, f.companyId, [again], NOW)).toBe(1);
    const unsent = await createMountNcSource(db, f.companyId).listUnsent(
      "2999-01-01T00:00:00.000Z",
      NOW,
      20
    );
    expect(unsent.filter((id) => mine.includes(id))).toEqual([again]);
  });

  test("a retry clears only the problem, keeping the rest of the link", async ({
    db
  }) => {
    const completion = {
      state: "waiting" as const,
      dispositionId: "d_asis",
      dueAt: LATER,
      at: NOW
    };
    const ncId = await ncWith(
      db,
      "retry-keeps",
      { sentAt: NOW, completion, problem: problem() },
      "mount-retry-keeps"
    );

    expect(await retryMountNcs(db, f.companyId, [ncId], NOW)).toBe(1);
    const row = await createMountNcSource(db, f.companyId).getLink(ncId);
    expect(row?.link).toEqual({ sentAt: NOW, completion, problem: null });
  });

  test("another company's NC is neither retried nor found by its Mount id", async ({
    db
  }) => {
    const theirs = await ncWith(
      db,
      "theirs",
      { problem: problem({ final: true }) },
      `${g.prefix}-mount-theirs`,
      g
    );

    expect(await retryMountNcs(db, f.companyId, [theirs], NOW)).toBe(0);
    expect(
      (
        await createMountNcSource(db, f.companyId).getLinksByExternalIds([
          `${g.prefix}-mount-theirs`
        ])
      ).size
    ).toBe(0);
    expect(
      (await createMountNcSource(db, g.companyId).getLink(theirs))?.link.problem
        ?.final
    ).toBe(true);
  });
});

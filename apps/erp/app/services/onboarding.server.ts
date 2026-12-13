// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { CarbonEdition, readClaimsFresh } from "@carbon/auth";
import type { getCarbonServiceRole } from "@carbon/auth/client.server";
import type { Database } from "@carbon/database";
import { admits, userActor } from "@carbon/database/access";
import { trigger } from "@carbon/jobs";
import { getLogger } from "@carbon/logger";
import { Edition } from "@carbon/utils/types";
import { getLocalTimeZone } from "@internationalized/date";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { z } from "zod";
import { insertEmployeeJob } from "~/modules/people/people.service";
import {
  getLocationsList,
  upsertLocation
} from "~/modules/resources/resources.service";
import type { companyValidator } from "~/modules/settings/settings.models";
import {
  getCompanies,
  insertCompany,
  seedCompany,
  startCompanyTemplate,
  unpackStagedBackupArchive,
  updateCompany,
  updateCompanyWithBaseCurrencyChange
} from "~/modules/settings/settings.service";
import { invokePosting } from "~/modules/shared/shared.service";
import { getDatabaseClient } from "~/services/database.server";

type ServiceRole = ReturnType<typeof getCarbonServiceRole>;

const logger = getLogger("erp", "onboarding");

/** Where onboarding stages a user's `.carbon.tar.gz` before the company exists. */
export function onboardingBackupPrefix(userId: string): string {
  return `onboarding/${userId}`;
}

/**
 * Provision a freshly-created company's data. "Restore from a backup" resolves
 * to the user's staged `.carbon.tar.gz`, reseed-imported on top of an
 * identity-only seed (the backup carries the chart of accounts + business data).
 * With no backup — a clean choice — fall back to a full clean seed.
 */
export async function provisionCompanyData(
  serviceRole: ServiceRole,
  {
    companyId,
    userId,
    backupPath
  }: {
    companyId: string;
    userId: string;
    /** The staged archive, from `onboardingBackupPrefix`. */
    backupPath: string | null;
  }
): Promise<void> {
  if (!backupPath) {
    const seed = await invokePosting(
      { db: getDatabaseClient(), companyId, userId },
      "seed-company",
      { identityOnly: false },
      seedCompany
    );
    if (seed.error) {
      logger.error("Failed to seed company", { error: seed.error });
      throw new Error("Fatal: failed to seed company");
    }
    return;
  }

  const seed = await invokePosting(
    { db: getDatabaseClient(), companyId, userId },
    "seed-company",
    { identityOnly: true },
    seedCompany
  );
  if (seed.error) {
    logger.error("Failed to seed company", { error: seed.error });
    throw new Error("Fatal: failed to seed company");
  }

  // Unpacked into a fresh `exports/<name>/` folder so it imports like any other
  // backup. One object per file: the archive as a single object would exceed the
  // bucket's per-object size cap (413) for a real backup carrying media.
  const { name: filePath, assetErrors } = await unpackStagedBackupArchive(
    serviceRole,
    companyId,
    backupPath
  );
  if (assetErrors > 0) {
    logger.warning("Backup upload lost files; its data still imports", {
      companyId,
      assetErrors
    });
  }

  // Kick off the import. The job runs asynchronously (the company's data
  // populates shortly after onboarding finishes), but the *enqueue* is awaited
  // and surfaced: a failed send (e.g. Inngest unreachable) would otherwise
  // leave the company with only the identity seed — an empty chart of accounts
  // — while onboarding reported success. Fail loudly instead, like the seed.
  try {
    await trigger("company-import", {
      companyId,
      userId,
      filePath
    });
  } catch (err) {
    logger.error("Failed to start company data import", { error: err });
    throw new Error("Fatal: failed to start company data import");
  }
}

/**
 * Enqueue the demo template. Callers must already have a headquarters location —
 * the dataset's pre-flight requires one. A failed enqueue is fatal rather than
 * silent, otherwise onboarding reports success over an empty company.
 */
async function applyTemplate(
  companyId: string,
  userId: string,
  template: string | null
): Promise<void> {
  if (!template) return;
  try {
    await startCompanyTemplate({ companyId, userId, datasetKey: template });
  } catch (err) {
    logger.error("Failed to start company template", { error: err });
    throw new Error("Fatal: failed to start company template");
  }
}

/**
 * Refuse unless `userId` is an employee of `companyId` with Settings → Company
 * at Edit there. Reads claims fresh from the database (not the Redis cache) so a
 * company the caller created moments ago in a failed first attempt counts.
 */
async function assertCanUpdateCompany(
  serviceRole: ServiceRole,
  userId: string,
  companyId: string
): Promise<void> {
  const read = await readClaimsFresh(serviceRole, userId, companyId).then(
    (claims) => ({ claims, error: null }),
    (error: unknown) => ({ claims: null, error })
  );
  const { claims } = read;

  const allowed =
    claims !== null &&
    admits(userActor(claims), companyId, { "settings.company": "Edit" });

  if (!allowed) {
    logger.error("Onboarding re-entry refused: caller cannot update company", {
      userId,
      companyId,
      role: claims?.role ?? null,
      error: read.error
    });
    throw new Response("You do not have permission to update this company", {
      status: 403
    });
  }
}

/**
 * Insert-or-update the onboarding company, provision its data, and create the
 * headquarters location plus the owner's employee job. Returns the companyId.
 * Called by the data-choice step: a clean seed, a demo template, or (internal
 * only) a restore from an uploaded backup.
 */
export async function provisionOnboardingCompany(
  serviceRole: ServiceRole,
  client: SupabaseClient<Database>,
  {
    userId,
    companyData,
    backupPath,
    template
  }: {
    userId: string;
    companyData: z.infer<typeof companyValidator> & {
      industryId?: string | null;
      customIndustryDescription?: string | null;
    };
    backupPath: string | null;
    /** Dataset key for "Use a demo template", else null. */
    template: string | null;
  }
): Promise<string> {
  const companies = await getCompanies(client, userId);
  const company = companies?.data?.[0];

  const locations = await getLocationsList(client, company?.id ?? "");
  const location = locations?.data?.[0];

  const addressData = {
    addressLine1: companyData.addressLine1,
    addressLine2: companyData.addressLine2,
    city: companyData.city,
    stateProvince: companyData.stateProvince,
    postalCode: companyData.postalCode,
    countryCode: companyData.countryCode
  };

  // Re-entry: a company + location already exist — just update them. No reseed.
  if (company && location) {
    // An import needs a company that isn't set up yet; ignoring the backup would
    // report success over data that never arrives.
    if (backupPath) {
      throw new Error(
        "This company is already set up. Restore the backup from Settings → Backups."
      );
    }
    // The re-entry target is simply the caller's first membership, and the
    // writes below run with the service role: they overwrite the company
    // profile and, for a template, wipe its business data. So the caller must
    // hold the authority that editing company settings needs — an employee
    // with Edit on Settings → Company — or any portal user / regular employee could
    // rewrite the company by POSTing this step.
    await assertCanUpdateCompany(serviceRole, userId, company.id!);

    // A new base goes through the change path, which moves the prices,
    // rates and records written in the old one; the trigger refuses it
    // anywhere else.
    const { baseCurrencyCode, ...details } = companyData;
    if (baseCurrencyCode && baseCurrencyCode !== company.baseCurrencyCode) {
      try {
        await updateCompanyWithBaseCurrencyChange(
          getDatabaseClient(),
          company.id!,
          { baseCurrencyCode, updatedBy: userId }
        );
      } catch (error) {
        logger.error("Failed to change the base currency", { error });
        throw new Error("Fatal: failed to update company");
      }
    }

    const [companyUpdate, locationUpdate] = await Promise.all([
      updateCompany(serviceRole, company.id!, {
        ...details,
        updatedBy: userId
      }),
      upsertLocation(serviceRole, {
        ...location,
        ...addressData,
        companyId: company.id!,
        timezone: companyData.timezone || getLocalTimeZone(),
        updatedBy: userId
      })
    ]);
    if (companyUpdate.error) {
      logger.error("Failed to update company", { error: companyUpdate.error });
      throw new Error("Fatal: failed to update company");
    }
    if (locationUpdate.error) {
      logger.error("Failed to update location", {
        error: locationUpdate.error
      });
      throw new Error("Fatal: failed to update location");
    }
    // Re-entry still honours the template. The job snapshots the company and
    // then WIPES its business data before seeding (revertible from the
    // snapshot) — it no longer refuses a company that already has items.
    await applyTemplate(company.id!, userId, template);
    return company.id!;
  }

  const companyInsert = await insertCompany(serviceRole, companyData);
  if (companyInsert.error) {
    logger.error("Failed to insert company", { error: companyInsert.error });
    throw new Error("Fatal: failed to insert company");
  }
  const companyId = companyInsert.data?.id;
  if (!companyId) {
    throw new Error("Fatal: failed to get company ID");
  }

  await provisionCompanyData(serviceRole, {
    companyId,
    userId,
    backupPath
  });

  if (CarbonEdition === Edition.Cloud) {
    trigger("onboard", {
      type: "lead",
      companyId,
      userId
    });
  }

  const locationInsert = await upsertLocation(serviceRole, {
    ...addressData,
    name: "Headquarters",
    companyId,
    timezone: companyData.timezone || getLocalTimeZone(),
    createdBy: userId
  });
  if (locationInsert.error) {
    logger.error("Failed to insert location", { error: locationInsert.error });
    throw new Error("Fatal: failed to insert location");
  }
  const locationId = locationInsert.data?.id;
  if (!locationId) {
    throw new Error("Fatal: failed to get location ID");
  }

  const job = await insertEmployeeJob(serviceRole, {
    id: userId,
    companyId,
    locationId
  });
  if (job.error) {
    logger.error("Failed to insert job", { error: job.error });
    throw new Error("Fatal: failed to insert job");
  }

  // Deliberately after upsertLocation — the pre-flight needs that location.
  await applyTemplate(companyId, userId, template);

  return companyId;
}

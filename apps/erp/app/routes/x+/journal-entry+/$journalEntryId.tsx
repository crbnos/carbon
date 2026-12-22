// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { error } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { Permissions } from "@carbon/database/access";
import { RecordOutlet } from "@carbon/react";
import { redirect } from "@carbon/utils/redirect";
import { msg } from "@lingui/core/macro";
import type { LoaderFunctionArgs, MetaFunction } from "react-router";
import { useLoaderData } from "react-router";
import { DocumentPage, DocumentSidebar } from "~/components/DocumentPage";
import { getJournalEntryRelatedItems } from "~/modules/accounting/accounting.service";
import {
  JournalEntryDocuments,
  JournalEntryHeader
} from "~/modules/accounting/ui/JournalEntries";
import { detailBreadcrumb, type Handle } from "~/utils/handle";
import { recordMeta } from "~/utils/meta";
import { path } from "~/utils/path";

export const handle: Handle = {
  breadcrumb: detailBreadcrumb(
    { breadcrumb: msg`Journal Entries`, to: path.to.accountingJournals },
    (data) => data?.journalEntry?.journalEntryId
  )
};

export const meta: MetaFunction<typeof loader> = ({ data }) =>
  recordMeta(data?.journalEntry?.journalEntryId, "Journal Entry");

export async function loader({ request, params }: LoaderFunctionArgs) {
  const { client, companyId, api } = await authorize(
    request,
    Permissions.Accounting.JournalEntries.View
  );

  const { journalEntryId } = params;
  if (!journalEntryId) throw new Error("Could not find journalEntryId");

  const [journalEntry, companies, dimensions] = await Promise.all([
    api.accounting.getJournalEntry({ id: journalEntryId }),
    api.accounting.getCompaniesInGroup({}),
    api.accounting.getActiveDimensionsWithValues({})
  ]);

  if (journalEntry.error) {
    throw redirect(
      path.to.accountingJournals,
      await flash(
        request,
        error(journalEntry.error, "Failed to load journal entry")
      )
    );
  }

  if (journalEntry.data.companyId !== companyId) {
    throw redirect(path.to.accountingJournals);
  }

  const journalLineIds = (journalEntry.data.journalLine ?? []).map((l) => l.id);
  const lineDimensions = await api.accounting.getJournalLineDimensions({
    journalLineIds
  });

  return {
    journalEntry: journalEntry.data,
    companies: companies.data ?? [],
    dimensions: dimensions.data ?? [],
    lineDimensions: lineDimensions.data ?? {},
    relatedItems: getJournalEntryRelatedItems(client, companyId, {
      id: journalEntry.data.id,
      sourceType: journalEntry.data.sourceType,
      lines: (journalEntry.data.journalLine ?? []).map((line) => ({
        documentType: line.documentType,
        documentId: line.documentId
      })),
      accountingPeriodId: journalEntry.data.accountingPeriodId,
      reversalOfId: journalEntry.data.reversalOfId,
      reversedById: journalEntry.data.reversedById
    })
  };
}

export default function JournalEntryRoute() {
  const { journalEntry } = useLoaderData<typeof loader>();
  return (
    <DocumentPage
      header={<JournalEntryHeader />}
      sidebar={
        <DocumentSidebar
          documents={<JournalEntryDocuments />}
          activity={{
            entityType: "journalEntry",
            entityId: journalEntry.id,
            refreshKey: `${journalEntry.updatedAt ?? ""}:${journalEntry.status}`
          }}
        />
      }
    >
      <RecordOutlet />
    </DocumentPage>
  );
}

// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  type ProductionRecordFormat,
  type ProductionRecordLabel,
  type ProductionRecordValue,
  productionRecordHeader,
  productionRecordSections
} from "@carbon/database/production-record";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Badge,
  Button,
  Card,
  CardAttribute,
  CardAttributeLabel,
  CardAttributes,
  CardAttributeValue,
  CardContent,
  CardHeader,
  CardTitle,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  HStack,
  Table,
  Tbody,
  Td,
  Th,
  Thead,
  Tr,
  useDisclosure,
  VStack
} from "@carbon/react";
import { formatDate } from "@carbon/utils/date";
import { formatQuantity } from "@carbon/utils/format";
import { Plural, Trans, useLingui } from "@lingui/react/macro";
import { useLocale } from "@react-aria/i18n";
import { type ReactNode, useState } from "react";
import { LuChevronDown, LuHistory, LuTriangleAlert } from "react-icons/lu";
import { VersionMenu } from "~/components";
import { usePermissions } from "~/hooks";
import { path } from "~/utils/path";
import { isProductionRecordReviewable } from "../../production.models";
import type {
  ProductionRecordPageData,
  ProductionRecordVersion
} from "../../types";
import ProductionRecordConfirmModal from "./ProductionRecordConfirmModal";
import ProductionRecordReviewModal from "./ProductionRecordReviewModal";
import ProductionRecordStatus from "./ProductionRecordStatus";

type VersionEntry = {
  key: string;
  version: number | null;
  status: ProductionRecordVersion["status"] | "Live";
};

const LIVE_KEY = "live";

export default function ProductionRecordView({
  data,
  jobId
}: {
  data: ProductionRecordPageData;
  jobId: string;
}) {
  const { t } = useLingui();
  const { locale } = useLocale();
  const permissions = usePermissions();
  const reviewModal = useDisclosure();
  const confirmModal = useDisclosure();

  const { record: shown, selected, versions, supersededBy } = data;
  const reviewed = versions.find((v) => v.status === "Reviewed") ?? null;
  const confirmed = versions.find((v) => v.status === "Confirmed") ?? null;
  const isReviewable = isProductionRecordReviewable(data.jobStatus);
  const changedSince = data.changedSinceConfirmed ? confirmed : null;
  const supersededOn = supersededBy
    ? formatDate(supersededBy.confirmedAt, { dateStyle: "medium" }, locale)
    : null;

  const canReview =
    permissions.has({ "production.jobs": "Edit" }) && isReviewable;
  // Confirm acts on the version on screen, so it shows only on the Reviewed one,
  // and not on a Job reopened since the review (the server refuses it).
  const canConfirm =
    permissions.has({ "production.jobs": "Full" }) &&
    isReviewable &&
    selected?.status === "Reviewed";
  // Kept after close so the modal's content stays on screen while it animates out.
  const [confirming, setConfirming] = useState<ProductionRecordVersion | null>(
    null
  );

  const entries: VersionEntry[] = [
    { key: LIVE_KEY, version: null, status: "Live" },
    ...versions.map((v) => ({
      key: v.id,
      version: v.version,
      status: v.status
    }))
  ];
  const downloadVersion = selected?.version;

  const labels = useProductionRecordLabels();
  const cell = (
    format: ProductionRecordFormat,
    value: ProductionRecordValue
  ): ReactNode => {
    if (value === null) return null;
    if (Array.isArray(value)) return value.join(", ");
    if (format === "quantity") return formatQuantity(Number(value), locale);
    if (format === "date") return formatDate(String(value), undefined, locale);
    if (format === "days") {
      return <Plural value={Number(value)} one="# day" other="# days" />;
    }
    return value;
  };

  return (
    <div className="h-full w-full items-start overflow-y-auto scrollbar-hide">
      <VStack spacing={4} className="p-4">
        <HStack className="w-full justify-between flex-wrap">
          <HStack>
            {selected ? (
              <>
                <Badge variant="outline">V{selected.version}</Badge>
                <ProductionRecordStatus status={selected.status} />
              </>
            ) : (
              <ProductionRecordStatus status="Live" />
            )}
          </HStack>
          <HStack>
            <VersionMenu<VersionEntry>
              versions={entries}
              currentVersionId={selected?.id ?? LIVE_KEY}
              getKey={(v) => v.key}
              getHref={(v) =>
                `${path.to.jobProductionRecord(jobId)}?version=${v.version ?? LIVE_KEY}`
              }
              renderLabel={(v) =>
                v.version === null ? (
                  <span>{t`Live record`}</span>
                ) : (
                  <Badge variant="outline">V{v.version}</Badge>
                )
              }
              renderStatus={(v) => <ProductionRecordStatus status={v.status} />}
            />
            {canReview && (
              <Button variant="secondary" onClick={reviewModal.onOpen}>
                <Trans>Review</Trans>
              </Button>
            )}
            {canConfirm && (
              <Button
                variant="primary"
                onClick={() => {
                  setConfirming(selected);
                  confirmModal.onOpen();
                }}
              >
                <Trans>Confirm</Trans>
              </Button>
            )}
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="secondary" rightIcon={<LuChevronDown />}>
                  <Trans>Download</Trans>
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem asChild>
                  <a
                    target="_blank"
                    rel="noreferrer"
                    href={path.to.file.jobProductionRecordPdf(
                      jobId,
                      downloadVersion
                    )}
                  >
                    <Trans>PDF</Trans>
                  </a>
                </DropdownMenuItem>
                <DropdownMenuItem asChild>
                  <a
                    target="_blank"
                    rel="noreferrer"
                    href={path.to.api.jobProductionRecordCsv(
                      jobId,
                      downloadVersion
                    )}
                  >
                    <Trans>CSV</Trans>
                  </a>
                </DropdownMenuItem>
                <DropdownMenuItem asChild>
                  <a
                    target="_blank"
                    rel="noreferrer"
                    href={path.to.api.jobProductionRecordJson(
                      jobId,
                      downloadVersion
                    )}
                  >
                    <Trans>JSON</Trans>
                  </a>
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </HStack>
        </HStack>

        {/* The changed-record banner already says when review opens. */}
        {!isReviewable && !changedSince && (
          <p className="text-sm text-muted-foreground">
            <Trans>Review opens when the Job is completed.</Trans>
          </p>
        )}

        {changedSince && (
          <Alert variant="warning">
            <LuTriangleAlert />
            <AlertTitle>
              {t`The Job changed after version ${changedSince.version} was confirmed`}
            </AlertTitle>
            <AlertDescription>
              {isReviewable ? (
                <Trans>
                  Review the record to make a correction as the next version.
                </Trans>
              ) : (
                <Trans>
                  Review opens again when the Job is completed, to make a
                  correction as the next version.
                </Trans>
              )}
            </AlertDescription>
          </Alert>
        )}

        {selected?.status === "Superseded" && (
          <Alert variant="warning">
            <LuHistory />
            <AlertTitle>
              {supersededBy
                ? t`Superseded by version ${supersededBy.version} on ${supersededOn}`
                : t`Superseded`}
            </AlertTitle>
            <AlertDescription>
              <Trans>
                This version is kept for history. It is not the valid record.
              </Trans>
            </AlertDescription>
          </Alert>
        )}

        {selected?.correctionReason && (
          <Card>
            <CardHeader>
              <CardTitle>
                <Trans>Correction reason</Trans>
              </CardTitle>
            </CardHeader>
            <CardContent>
              <p className="text-sm whitespace-pre-wrap">
                {selected.correctionReason}
              </p>
            </CardContent>
          </Card>
        )}

        <Card>
          <CardHeader>
            <CardTitle>
              <Trans>Header</Trans>
            </CardTitle>
          </CardHeader>
          <CardContent>
            <CardAttributes className="md:flex-wrap gap-y-4">
              {productionRecordHeader(shown).map((field) => (
                <Attribute
                  key={field.label}
                  label={labels[field.label]}
                  value={
                    field.unit
                      ? withUnit(cell(field.format, field.value), field.unit)
                      : cell(field.format, field.value)
                  }
                />
              ))}
              {shown.job.customFields.map((field, index) => (
                <Attribute
                  key={`${index}:${field.name}`}
                  label={field.name}
                  value={
                    field.value === "Yes"
                      ? t`Yes`
                      : field.value === "No"
                        ? t`No`
                        : field.value
                  }
                />
              ))}
            </CardAttributes>
          </CardContent>
        </Card>

        {productionRecordSections(shown).map((section) => (
          <Card key={section.csvSection}>
            <CardHeader>
              <CardTitle>{labels[section.title]}</CardTitle>
            </CardHeader>
            <CardContent>
              {section.rows.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  <Trans>Nothing recorded.</Trans>
                </p>
              ) : (
                <Table>
                  <Thead>
                    <Tr>
                      {section.columns.map((column) => (
                        <Th
                          key={column.label}
                          className={cellClass[column.format]}
                        >
                          {labels[column.label]}
                        </Th>
                      ))}
                    </Tr>
                  </Thead>
                  <Tbody>
                    {section.rows.map((cells, index) => (
                      <Tr key={index}>
                        {section.columns.map((column, i) => (
                          <Td
                            key={column.label}
                            className={cellClass[column.format]}
                          >
                            {cell(column.format, cells[i] ?? null)}
                          </Td>
                        ))}
                      </Tr>
                    ))}
                  </Tbody>
                </Table>
              )}
            </CardContent>
          </Card>
        ))}

        {selected && (
          <Card>
            <CardHeader>
              <CardTitle>
                <Trans>Sign-off</Trans>
              </CardTitle>
            </CardHeader>
            <CardContent>
              <CardAttributes>
                <Attribute
                  label={t`Reviewed By`}
                  value={signOff(
                    selected.reviewedByName,
                    selected.reviewedAt,
                    locale
                  )}
                />
                <Attribute
                  label={t`Confirmed By`}
                  value={signOff(
                    selected.confirmedByName,
                    selected.confirmedAt,
                    locale
                  )}
                />
              </CardAttributes>
            </CardContent>
          </Card>
        )}
      </VStack>

      <ProductionRecordReviewModal
        open={reviewModal.isOpen}
        jobId={jobId}
        hasConfirmed={confirmed !== null}
        hasReviewed={reviewed !== null}
        onClose={reviewModal.onClose}
      />
      <ProductionRecordConfirmModal
        open={confirmModal.isOpen}
        jobId={jobId}
        record={confirming}
        onClose={confirmModal.onClose}
      />
    </div>
  );
}

function withUnit(value: ReactNode, unit: string) {
  return (
    <>
      {value} {unit}
    </>
  );
}

function signOff(name: string | null, at: string | null, locale: string) {
  if (!at) return "—";
  const when = formatDate(
    at,
    { dateStyle: "medium", timeStyle: "short" },
    locale
  );
  return [name, when].filter(Boolean).join(" · ");
}

function Attribute({ label, value }: { label: string; value: ReactNode }) {
  return (
    <CardAttribute>
      <CardAttributeLabel>{label}</CardAttributeLabel>
      <CardAttributeValue>{value || "—"}</CardAttributeValue>
    </CardAttribute>
  );
}

const cellClass: Record<ProductionRecordFormat, string | undefined> = {
  text: undefined,
  list: undefined,
  id: "whitespace-nowrap",
  date: "whitespace-nowrap",
  days: undefined,
  quantity: "text-right tabular-nums"
};

function useProductionRecordLabels(): Record<ProductionRecordLabel, string> {
  const { t } = useLingui();
  return {
    Company: t`Company`,
    Address: t`Address`,
    "Tax ID": t`Tax ID`,
    "VAT Number": t`VAT Number`,
    Job: t`Job`,
    Item: t`Item`,
    Quantity: t`Quantity`,
    Location: t`Location`,
    "Start Date": t`Start Date`,
    "End Date": t`End Date`,
    Duration: t`Duration`,
    Materials: t`Materials`,
    Steps: t`Steps`,
    Scrap: t`Scrap`,
    Output: t`Output`,
    "Purchase Documents": t`Purchase Documents`,
    Step: t`Step`,
    Description: t`Description`,
    "Batch or Serial": t`Batch or Serial`,
    Unit: t`Unit`,
    "First Date": t`First Date`,
    People: t`People`,
    Equipment: t`Equipment`,
    Date: t`Date`,
    Reason: t`Reason`,
    "Storage Unit": t`Storage Unit`,
    Receipt: t`Receipt`,
    "Purchase Order": t`Purchase Order`
  };
}

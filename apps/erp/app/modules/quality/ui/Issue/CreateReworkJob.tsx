// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Permissions } from "@carbon/database/access";
import {
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  VStack
} from "@carbon/react";
import { Trans, useLingui } from "@lingui/react/macro";
import { LuRotateCcw } from "react-icons/lu";
import { Link } from "react-router";
import { usePermissions, useQuantityFormatter } from "~/hooks";
import { path } from "~/utils/path";

type ReworkLine = {
  id: string;
  documentReadableId: string;
  disposition?: string | null;
  quantity?: number | null;
};

/**
 * The Issue → rework job bridge: a line dispositioned Rework opens the New
 * Job page on its Rework tab, with the line's item, location and units. The
 * units stay On Hold until the rework job takes them.
 */
export function CreateReworkJob({
  lines,
  isDisabled
}: {
  lines: ReworkLine[];
  isDisabled: boolean;
}) {
  const { t } = useLingui();
  const permissions = usePermissions();
  const formatQuantity = useQuantityFormatter();

  const reworkLines = lines.filter((line) => line.disposition === "Rework");
  if (
    reworkLines.length === 0 ||
    !permissions.has(Permissions.Production.Jobs.Create)
  ) {
    return null;
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t`Rework`}</CardTitle>
      </CardHeader>
      <CardContent>
        <VStack spacing={4}>
          <p className="text-sm text-muted-foreground">
            {t`Make a rework job for the quantities dispositioned Rework. The job takes the units from stock, and the issue's hold on them ends when the job returns them.`}
          </p>
          <ul className="w-full divide-y divide-border rounded-lg border border-border">
            {reworkLines.map((line) => (
              <li
                key={line.id}
                className="flex items-center justify-between gap-4 px-4 py-2"
              >
                <span className="min-w-0 flex-1 truncate text-sm font-medium">
                  {line.documentReadableId}
                  <span className="ml-2 font-normal text-muted-foreground">
                    {formatQuantity(line.quantity ?? 0)}
                  </span>
                </span>
                {isDisabled ? (
                  <Button
                    variant="secondary"
                    leftIcon={<LuRotateCcw />}
                    isDisabled
                    className="shrink-0"
                  >
                    <Trans>Create Rework Job</Trans>
                  </Button>
                ) : (
                  <Button
                    asChild
                    variant="secondary"
                    leftIcon={<LuRotateCcw />}
                    className="shrink-0"
                  >
                    <Link
                      to={`${path.to.newJob}?nonConformanceItemId=${line.id}`}
                    >
                      <Trans>Create Rework Job</Trans>
                    </Link>
                  </Button>
                )}
              </li>
            ))}
          </ul>
        </VStack>
      </CardContent>
    </Card>
  );
}

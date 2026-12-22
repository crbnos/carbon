// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  Button,
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  HStack
} from "@carbon/react";
import { Plural, Trans } from "@lingui/react/macro";
import type { ComponentType } from "react";
import { LuPencil } from "react-icons/lu";
import { Link } from "react-router";
import type { MethodRoot } from "~/modules/items/items.models";
import type { MethodSummary as Summary } from "~/modules/items/items.service";
import { path } from "~/utils/path";

/**
 * A method level at a glance, with a link to its editor. `operationSummary`
 * renders under each operation (a job's live progress).
 */
export function MethodSummary({
  root,
  summary,
  isDisabled,
  operationSummary: OperationSummary
}: {
  root: MethodRoot;
  summary: Summary;
  isDisabled: boolean;
  operationSummary?: ComponentType<{ operationId: string }>;
}) {
  const { operations, materialCount, draftChangeCount } = summary;
  const operationCount = operations.length;
  const stepCount = operations.reduce((sum, o) => sum + o.stepCount, 0);
  const editLink = (
    <Button
      asChild
      variant={isDisabled ? "secondary" : "primary"}
      leftIcon={<LuPencil />}
    >
      <Link to={path.to.method(root.type, root.id)}>
        {isDisabled ? <Trans>View method</Trans> : <Trans>Edit method</Trans>}
      </Link>
    </Button>
  );

  return (
    <Card className="@container">
      <HStack className="justify-between items-start">
        <CardHeader className="min-w-0">
          <CardTitle>
            <Trans>Method</Trans>
          </CardTitle>
          <CardDescription>
            <Plural
              value={operationCount}
              one="# operation"
              other="# operations"
            />
            {" · "}
            <Plural value={stepCount} one="# step" other="# steps" />
            {" · "}
            <Plural
              value={materialCount}
              one="# material"
              other="# materials"
            />
          </CardDescription>
          {draftChangeCount > 0 && (
            <CardDescription className="text-foreground">
              <Plural
                value={draftChangeCount}
                one="You have # unsaved change in your draft"
                other="You have # unsaved changes in your draft"
              />
            </CardDescription>
          )}
        </CardHeader>
        <CardAction>{editLink}</CardAction>
      </HStack>
      <CardContent className="p-0 max-md:p-0">
        {operationCount === 0 ? (
          <div className="flex flex-col items-center gap-3 py-8 text-sm text-muted-foreground">
            <Trans>No operations yet</Trans>
            {editLink}
          </div>
        ) : (
          <ol className="divide-y divide-border">
            {operations.map((operation) => (
              <OperationRow
                key={operation.id}
                operation={operation}
                operationSummary={OperationSummary}
              />
            ))}
          </ol>
        )}
      </CardContent>
    </Card>
  );
}

function OperationRow({
  operation,
  operationSummary: OperationSummary
}: {
  operation: Summary["operations"][number];
  operationSummary?: ComponentType<{ operationId: string }>;
}) {
  const { id, order, description, processName, workCenterName, stepCount } =
    operation;
  return (
    <li className="flex flex-col gap-2 px-4 py-2">
      <div className="grid grid-cols-[2.5rem_minmax(0,1fr)_auto] items-center gap-x-3 text-sm @lg:grid-cols-[2.5rem_minmax(0,2fr)_minmax(0,1fr)_minmax(0,1fr)_auto]">
        <span className="text-xs tabular-nums text-muted-foreground">
          {order}
        </span>
        <span className="truncate font-medium" title={description ?? undefined}>
          {description}
        </span>
        <span className="hidden truncate text-muted-foreground @lg:block">
          {processName}
        </span>
        <span className="hidden truncate text-muted-foreground @lg:block">
          {workCenterName}
        </span>
        <span className="whitespace-nowrap text-xs text-muted-foreground">
          <Plural value={stepCount} one="# step" other="# steps" />
        </span>
      </div>
      {OperationSummary && <OperationSummary operationId={id} />}
    </li>
  );
}

// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuIcon,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
  IconButton
} from "@carbon/react";
import { useLingui } from "@lingui/react/macro";
import { IssueTaskStatusIcon } from "~/components/Icons";
import {
  type ActionTaskStatus,
  actionTaskStatusActions
} from "./ActionTaskCard";

const statuses = Object.keys(actionTaskStatusActions) as ActionTaskStatus[];

/**
 * Icon-only status control for an action-task card: the current status as an
 * icon (with tooltip), opening a dropdown to jump to any status. Shared by
 * Quality issues and Change Notices so both read identically — and it renders an
 * icon, not the status word, so there's no text to truncate in the card footer.
 */
export function ActionTaskStatusButton({
  taskName,
  status,
  onChange,
  isDisabled,
  className
}: {
  taskName: string;
  status: ActionTaskStatus;
  onChange: (next: ActionTaskStatus) => void;
  isDisabled?: boolean;
  className?: string;
}) {
  const { t } = useLingui();

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <IconButton
          size="sm"
          variant="ghost"
          className={className}
          aria-label={
            taskName ? t`Change status of ${taskName}` : t`Change status`
          }
          icon={<IssueTaskStatusIcon status={status} />}
          isDisabled={isDisabled}
        />
      </DropdownMenuTrigger>
      {!isDisabled && (
        <DropdownMenuContent align="start">
          <DropdownMenuRadioGroup
            value={status}
            onValueChange={(next) => onChange(next as ActionTaskStatus)}
          >
            {statuses.map((s) => (
              <DropdownMenuRadioItem key={s} value={s}>
                <DropdownMenuIcon icon={<IssueTaskStatusIcon status={s} />} />
                <span>{s}</span>
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      )}
    </DropdownMenu>
  );
}

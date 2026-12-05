// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Canonical visual tokens for owners and statuses. Single source so a colour or
// label change lands everywhere at once (previously these maps were re-declared
// in RolesView, BoardTable, etc.). Adding an owner/status = one entry here.

import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import type { CustomizationStatus, Owner, TaskValue } from "../../types";

/**
 * `Badge` variant of each customization status (labels: CUSTOMIZATION_STATUSES).
 */
export const CUSTOMIZATION_STATUS_VARIANTS: Record<
  CustomizationStatus,
  "gray" | "blue" | "yellow" | "green" | "outline"
> = {
  proposed: "gray",
  agreed: "blue",
  inProgress: "yellow",
  done: "green",
  dropped: "outline"
};

export interface OwnerToken {
  label: MessageDescriptor;
  // `Badge` variant used to render the owner pill (single source of truth so
  // every surface — legend, role rows, gate rows — reads the same).
  variant: "blue" | "green" | "outline";
}

export const OWNER_TOKENS: Record<Owner, OwnerToken> = {
  carbon: {
    label: msg`Carbon`,
    variant: "blue"
  },
  you: {
    label: msg`You`,
    variant: "green"
  },
  shared: {
    label: msg`Shared`,
    variant: "outline"
  }
};

export interface StatusToken {
  label: MessageDescriptor;
  cls: string;
  dot: string;
}

export const TASK_STATUS_TOKENS: Record<TaskValue, StatusToken> = {
  todo: {
    label: msg`Not started`,
    dot: "bg-muted-foreground/50",
    cls: "border text-muted-foreground"
  },
  prog: {
    label: msg`In progress`,
    dot: "bg-blue-500",
    cls: "bg-blue-500/10 text-blue-600 dark:text-blue-400"
  },
  blocked: {
    label: msg`Blocked`,
    dot: "bg-red-500",
    cls: "bg-red-500/10 text-red-600 dark:text-red-400"
  },
  done: {
    label: msg`Done`,
    dot: "bg-emerald-500",
    cls: "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400"
  }
};

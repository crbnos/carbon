// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { ComponentProps } from "react";
import { Badge } from "./Badge";
import { cn } from "./utils/cn";

export interface CountProps extends ComponentProps<typeof Badge> {
  count: number;
}

const Count = ({ count, className, ...props }: CountProps) => {
  const c = count > 99 ? "99+" : count;
  return (
    <Badge
      variant="secondary"
      // A cut count reads as a different number, so the label beside it gives way.
      className={cn("shrink-0 tabular-nums", className)}
      {...props}
    >{`${c}`}</Badge>
  );
};

export { Count };

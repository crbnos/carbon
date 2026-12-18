// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { getLogger } from "@carbon/logger";
import { SidebarTrigger } from "@carbon/react";
import {
  type InspectionSaveTarget,
  type InspectionScreenConfig,
  InspectionScreenProvider,
  type InspectionSend
} from "@carbon/shop-floor/ui";
import { type ReactNode, useMemo } from "react";
import { LuChevronLeft } from "react-icons/lu";
import { Link } from "react-router";
import { useUser } from "#/hooks";
import { path } from "#/utils/path";

const logger = getLogger("mes", "inspection");

const ROUTES: Record<InspectionSaveTarget, (inspectionId: string) => string> = {
  measurement: path.to.inspectionMeasurement,
  sample: path.to.inspectionSample,
  gauge: path.to.inspectionGauge
};

const send: InspectionSend = async (target, inspectionId, form) => {
  const response = await fetch(ROUTES[target](inspectionId), {
    method: "post",
    body: form
  }).catch((error) => {
    logger.warning("Failed to send an inspection save", {
      inspectionId,
      target,
      error
    });
    return null;
  });
  if (!response) return null;
  return {
    ok: response.ok,
    body: await response.json().catch(() => null)
  };
};

/** The shared inspection screen in the MES: saves post to the lot's routes. */
export function MesInspectionScreen({ children }: { children: ReactNode }) {
  const { company } = useUser();
  const value = useMemo<InspectionScreenConfig>(
    () => ({
      send,
      company: {
        name: company.name,
        logoLight: company.logoLightIcon,
        logoDark: company.logoDarkIcon
      },
      headerStart: <SidebarTrigger className="size-9" />
    }),
    [company.name, company.logoLightIcon, company.logoDarkIcon]
  );
  return (
    <InspectionScreenProvider value={value}>
      {children}
    </InspectionScreenProvider>
  );
}

/** The lot header's quiet way back, as the MES work-screen header draws it. */
export function InspectionBackLink({
  to,
  label
}: {
  to: string;
  label: ReactNode;
}) {
  return (
    <Link
      to={to}
      className="flex h-9 items-center gap-1 rounded-lg px-2 text-sm text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
    >
      <LuChevronLeft className="size-4" />
      <span className="hidden xl:inline">{label}</span>
    </Link>
  );
}

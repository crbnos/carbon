// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { RecordOutlet, VStack } from "@carbon/react";
import { msg } from "@lingui/core/macro";
import type { LoaderFunctionArgs } from "react-router";
import { useLoaderData } from "react-router";
import PauseReasonsTable from "~/modules/production/ui/PauseReasons/PauseReasonsTable";
import type { Handle } from "~/utils/handle";
import { loadListPage } from "~/utils/list-registry/load.server";
import { pauseReasonsList } from "~/utils/list-registry/production.server";
import { path } from "~/utils/path";

export const handle: Handle = {
  breadcrumb: msg`Pause Reasons`,
  to: path.to.pauseReasons
};

export async function loader({ request }: LoaderFunctionArgs) {
  return loadListPage(request, pauseReasonsList, { dataKey: "data" });
}

export default function PauseReasonsRoute() {
  const { data, count, infinite } = useLoaderData<typeof loader>();

  return (
    <VStack spacing={0} className="h-full">
      <PauseReasonsTable data={data} count={count} infinite={infinite} />
      <RecordOutlet />
    </VStack>
  );
}

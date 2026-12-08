// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { redirect, redirectBeforeLoaders } from "@carbon/utils/redirect";
import type { LoaderFunctionArgs } from "react-router";
import { path } from "~/utils/path";

/** A Draft reopens its setup on the Units step: its details are saved. */
export async function loader({ params }: LoaderFunctionArgs) {
  const { id } = params;
  if (!id) throw new Error("Could not find id");
  throw redirect(path.to.rentalAgreementSetup(id, "units"));
}

export const middleware = [redirectBeforeLoaders(loader)];

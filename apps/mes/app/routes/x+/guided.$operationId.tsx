// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { ComponentProps } from "react";
import type { LoaderFunctionArgs, MetaFunction } from "react-router";
import { useLoaderData, useParams } from "react-router";
import { AssemblyView } from "#/components/AssemblyView";
import { loadStepScreen } from "#/services/step-screen.server";
import { recordMeta } from "#/utils/meta";
import { stepScreenHandle } from "#/utils/stepScreen";

export const handle = stepScreenHandle;

export const meta: MetaFunction<typeof loader> = ({ data }) =>
  recordMeta(
    [data?.operation?.jobReadableId, data?.operation?.description],
    "Operation"
  );

export async function loader(args: LoaderFunctionArgs) {
  return loadStepScreen(args, "guided");
}

/**
 * The step-by-step screen for a Process operation that has steps: the Assembly
 * screen without its assembly-only behavior (`AssemblyView` reads the type).
 */
export default function GuidedRoute() {
  const { operationId } = useParams();
  if (!operationId) throw new Error("Operation ID is required");

  const data = useLoaderData<typeof loader>();
  // The generated DB types leave JSONB columns as `Json`; the slide annotations
  // are written exclusively by the ERP editors through slideAnnotationValidator,
  // so the view's narrowed pin type is the real runtime shape.
  const procedure = data.procedure as unknown as ComponentProps<
    typeof AssemblyView
  >["procedure"];
  return (
    // Keyed by operation: the unit the operator holds belongs to one operation.
    <AssemblyView
      key={operationId}
      {...data}
      procedure={procedure}
      operationId={operationId}
    />
  );
}

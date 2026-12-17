// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { ValidatedForm } from "@carbon/form";
import {
  Badge,
  Button,
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  HStack,
  useDisclosure,
  VStack
} from "@carbon/react";
import { getTestId } from "@carbon/testing";
import { Trans, useLingui } from "@lingui/react/macro";
import { LuPlus } from "react-icons/lu";
import { Hyperlink } from "~/components";
import { Hidden, InspectionDocument, Submit } from "~/components/Form";
import { usePermissions } from "~/hooks";
import {
  type InspectionDocumentStatus,
  inspectionDocumentUsages,
  itemInspectionDocumentAssignmentValidator
} from "~/modules/quality/quality.models";
import type { ItemInspectionDocumentAssignment } from "~/modules/quality/types";
import InspectionDocumentForm from "~/modules/quality/ui/InspectionDocument/InspectionDocumentForm";
import { path } from "~/utils/path";

type ItemQualityViewProps = {
  itemId: string;
  actionPath: string;
  documents: {
    id: string;
    fileName: string | null;
    name: string | null;
    version: number;
    status: InspectionDocumentStatus;
  }[];
  assignments: ItemInspectionDocumentAssignment[];
};

// The item Quality tab: the item's inspection documents and the usage-slot
// assignments driving which document each inspection flow uses (Receipt for
// inbound inspection, First Article for AS9102 FAIs). Sampling
// rules live on the inspection document itself (default + per-feature).
const ItemQualityView = ({
  itemId,
  actionPath,
  documents,
  assignments
}: ItemQualityViewProps) => {
  const { t } = useLingui();
  const permissions = usePermissions();
  const canUpdate = permissions.has({ "quality.inspectionPlans": "Edit" });
  const newDocumentDisclosure = useDisclosure();
  // Archived plans are retired versions — hide them from the list. They stay
  // reachable from Quality → Inspection Plans.
  const visibleDocuments = documents.filter((doc) => doc.status !== "Archived");

  const usageSlots: Record<
    (typeof inspectionDocumentUsages)[number],
    { label: string; help?: string }
  > = {
    Receipt: { label: t`Receipt` },
    "First Article": {
      label: t`First Article`,
      help: t`Used for first article inspections of this part. Supersedes the part's only plan.`
    }
  };

  return (
    <VStack spacing={4} className="w-full">
      <Card>
        <HStack className="w-full justify-between items-start">
          <CardHeader>
            <CardTitle>
              <Trans>Inspection Plans</Trans>
            </CardTitle>
            <CardDescription>
              <Trans>Ballooned drawings with inspection features.</Trans>
            </CardDescription>
          </CardHeader>
          <CardAction>
            {permissions.has({ "quality.inspectionPlans": "Create" }) && (
              <Button
                variant="secondary"
                leftIcon={<LuPlus />}
                onClick={newDocumentDisclosure.onOpen}
              >
                <Trans>New</Trans>
              </Button>
            )}
          </CardAction>
        </HStack>
        <CardContent>
          {visibleDocuments.length === 0 ? (
            <p className="py-4 text-center text-sm text-muted-foreground">
              <Trans>No inspection plans</Trans>
            </p>
          ) : (
            <VStack spacing={0} className="w-full">
              {visibleDocuments.map((doc) => (
                <HStack
                  key={doc.id}
                  className="w-full justify-between border-b py-2 last:border-b-0"
                >
                  <Hyperlink to={path.to.inspectionDocument(doc.id)}>
                    <span className="text-sm font-medium">
                      {doc.name ?? doc.fileName ?? doc.id}
                    </span>
                  </Hyperlink>
                  <Badge
                    variant="secondary"
                    className="font-mono text-[0.625rem]"
                  >
                    v{doc.version}
                  </Badge>
                </HStack>
              ))}
            </VStack>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>
            <Trans>Inspection Plan Assignments</Trans>
          </CardTitle>
          <CardDescription>
            <Trans>
              Which document drives each inspection flow for this item.
            </Trans>
          </CardDescription>
        </CardHeader>
        <CardContent>
          <VStack spacing={4} className="w-full">
            {inspectionDocumentUsages.map((usage) => {
              const assignment = assignments.find((a) => a.usage === usage);
              return (
                <ValidatedForm
                  data-testid={getTestId("form", "part.inspection")}
                  key={usage}
                  method="post"
                  action={actionPath}
                  validator={itemInspectionDocumentAssignmentValidator}
                  defaultValues={{
                    itemId,
                    usage,
                    inspectionDocumentId: assignment?.inspectionDocumentId ?? ""
                  }}
                  className="w-full"
                >
                  <Hidden name="intent" value="assignment" />
                  <Hidden name="itemId" value={itemId} />
                  <Hidden name="usage" value={usage} />
                  <HStack className="w-full items-end gap-4">
                    <div className="flex-1">
                      <InspectionDocument
                        name="inspectionDocumentId"
                        label={usageSlots[usage].label}
                        help={usageSlots[usage].help}
                        itemId={itemId}
                        isOptional
                      />
                    </div>
                    <Submit
                      isDisabled={!canUpdate}
                      variant="secondary"
                      className="h-10 max-md:h-11"
                    >
                      <Trans>Save</Trans>
                    </Submit>
                  </HStack>
                </ValidatedForm>
              );
            })}
          </VStack>
        </CardContent>
      </Card>

      <InspectionDocumentForm
        open={newDocumentDisclosure.isOpen}
        initialValues={{ name: "", partId: itemId }}
        onClose={newDocumentDisclosure.onClose}
      />
    </VStack>
  );
};

export default ItemQualityView;

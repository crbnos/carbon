// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Permissions } from "@carbon/database/access";
import { ValidatedForm } from "@carbon/form";
import {
  Button,
  HStack,
  ModalDrawer,
  ModalDrawerBody,
  ModalDrawerContent,
  ModalDrawerFooter,
  ModalDrawerHeader,
  ModalDrawerProvider,
  ModalDrawerTitle,
  VStack
} from "@carbon/react";
import { Trans, useLingui } from "@lingui/react/macro";
import type { PostgrestResponse } from "@supabase/supabase-js";
import { useFetcher } from "react-router";
import type { z } from "zod";
import { Hidden, Input, Number, Process, Submit } from "~/components/Form";
import { usePermissions } from "~/hooks";
import { procedureValidator } from "~/modules/production/production.models";
import { path } from "~/utils/path";

type ProcedureFormProps = {
  initialValues: z.infer<typeof procedureValidator>;
  type: "new" | "copy";
  open?: boolean;
  onClose: (data?: { id: string; name: string }) => void;
};

const ProcedureForm = ({
  initialValues,
  type = "new",
  open = true,
  onClose
}: ProcedureFormProps) => {
  const permissions = usePermissions();
  const { t } = useLingui();
  const fetcher = useFetcher<PostgrestResponse<{ id: string }>>();

  const isEditing = initialValues.id !== undefined;
  const isDisabled = isEditing
    ? !permissions.has(Permissions.Production.Procedures.Edit)
    : !permissions.has(Permissions.Production.Procedures.Create);

  return (
    <ModalDrawerProvider type="modal">
      <ModalDrawer
        open={open}
        onOpenChange={(open) => {
          if (!open) onClose?.();
        }}
      >
        <ModalDrawerContent>
          <ValidatedForm
            validator={procedureValidator}
            method="post"
            action={
              isEditing
                ? path.to.procedure(initialValues.id!)
                : path.to.newProcedure
            }
            defaultValues={initialValues}
            fetcher={fetcher}
            className="flex flex-col h-full"
          >
            <ModalDrawerHeader>
              <ModalDrawerTitle>
                {type === "copy" ? (
                  <Trans>Copy Procedure</Trans>
                ) : (
                  <Trans>New Procedure</Trans>
                )}
              </ModalDrawerTitle>
            </ModalDrawerHeader>
            <ModalDrawerBody>
              <Hidden name="id" />
              <Hidden name="copyFromId" />
              {type === "copy" && (
                <>
                  <Hidden name="name" />
                  <Hidden name="processId" />
                  <Hidden name="content" />
                </>
              )}
              <VStack spacing={4}>
                {type === "new" && <Input name="name" label={t`Name`} />}
                <Number
                  name="version"
                  label={type === "copy" ? t`New Version` : t`Version`}
                  termId="procedure-version"
                  minValue={0}
                  helperText={
                    type === "copy"
                      ? t`The new version number of the procedure`
                      : t`The version of the new procedure`
                  }
                />
                {type === "new" && (
                  <Process name="processId" label={t`Process`} isOptional />
                )}
              </VStack>
            </ModalDrawerBody>
            <ModalDrawerFooter>
              <HStack>
                <Submit
                  isLoading={fetcher.state !== "idle"}
                  isDisabled={fetcher.state !== "idle" || isDisabled}
                >
                  <Trans>Save</Trans>
                </Submit>
                <Button size="md" variant="solid" onClick={() => onClose()}>
                  <Trans>Cancel</Trans>
                </Button>
              </HStack>
            </ModalDrawerFooter>
          </ValidatedForm>
        </ModalDrawerContent>
      </ModalDrawer>
    </ModalDrawerProvider>
  );
};

export default ProcedureForm;

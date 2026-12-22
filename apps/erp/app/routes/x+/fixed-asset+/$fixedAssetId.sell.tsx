// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { respond } from "@carbon/api/carbon.server";
import { error, notFound } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { Permissions } from "@carbon/database/access";
import { ValidatedForm, validator } from "@carbon/form";
import {
  Button,
  HStack,
  Modal,
  ModalBody,
  ModalContent,
  ModalFooter,
  ModalHeader,
  ModalTitle,
  useRouteDialog,
  VStack
} from "@carbon/react";
import { redirect } from "@carbon/utils/redirect";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { z } from "zod";
import { Customer, Submit } from "~/components/Form";
import { usePermissions } from "~/hooks";
import { path } from "~/utils/path";

const sellAssetValidator = z.object({
  customerId: z.string().min(1, { message: "Customer is required" })
});

export async function loader({ request, params }: LoaderFunctionArgs) {
  const { api } = await authorize(request, Permissions.Accounting.Assets.View);

  const { fixedAssetId } = params;
  if (!fixedAssetId) throw notFound("fixedAssetId not found");

  const asset = await api.accounting.getFixedAsset({ id: fixedAssetId });
  if (asset.error) {
    throw redirect(
      path.to.fixedAssets,
      await flash(request, error(asset.error, "Failed to get fixed asset"))
    );
  }

  if (!["Active", "Fully Depreciated"].includes(asset.data.status)) {
    throw redirect(
      path.to.fixedAsset(fixedAssetId),
      await flash(request, error(null, "Only active assets can be sold"))
    );
  }

  return null;
}

export async function action(args: ActionFunctionArgs) {
  const input = await validator(sellAssetValidator).request(args, {
    params: ["fixedAssetId"]
  });
  if ("invalid" in input) return input.invalid;
  const { fixedAssetId } = input.params;
  const { api } = await authorize(args.request);
  const result = await api.accounting.sellFixedAsset({
    fixedAssetId,
    customerId: input.data.customerId
  });
  return respond(args.request, result).redirect(
    result.data
      ? path.to.salesOrder(result.data.salesOrderId)
      : path.to.fixedAsset(fixedAssetId),
    { message: "Sales order created" }
  );
}

export default function SellFixedAssetRoute() {
  const dialog = useRouteDialog();
  const permissions = usePermissions();

  return (
    <Modal
      open={dialog.open}
      onOpenChange={(open) => {
        if (!open) dialog.close();
      }}
    >
      <ModalContent>
        <ValidatedForm validator={sellAssetValidator} method="post">
          <ModalHeader>
            <ModalTitle>Sell Asset</ModalTitle>
          </ModalHeader>
          <ModalBody>
            <VStack spacing={4}>
              <Customer name="customerId" label="Customer" />
            </VStack>
          </ModalBody>
          <ModalFooter>
            <HStack>
              <Submit
                isDisabled={
                  !permissions.has(Permissions.Sales.SalesOrders.Create)
                }
              >
                Create Sales Order
              </Submit>
              <Button size="md" variant="solid" onClick={dialog.close}>
                Cancel
              </Button>
            </HStack>
          </ModalFooter>
        </ValidatedForm>
      </ModalContent>
    </Modal>
  );
}

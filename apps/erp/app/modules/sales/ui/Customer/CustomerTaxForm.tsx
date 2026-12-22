// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { useCarbon } from "@carbon/auth";
import { Permissions } from "@carbon/database/access";
import { storage } from "@carbon/files";
import { ValidatedForm } from "@carbon/form";
import {
  Button,
  Card,
  CardContent,
  CardFooter,
  CardHeader,
  CardTitle,
  HStack,
  toast,
  toastError
} from "@carbon/react";
import { isEoriCountry } from "@carbon/utils/country";
import { Trans, useLingui } from "@lingui/react/macro";
import { nanoid } from "nanoid";
import { useCallback, useState } from "react";
import { LuPaperclip, LuTrash2 } from "react-icons/lu";
import type { z } from "zod";
import { FileDropzone } from "~/components";
import { Enumerable } from "~/components/Enumerable";
import {
  Boolean,
  Hidden,
  Input,
  Select,
  Submit,
  TaxCode
} from "~/components/Form";
import { usePermissions, useUser } from "~/hooks";
import { customerTaxValidator } from "~/modules/sales/sales.models";
import { taxExemptionReasons } from "~/modules/shared/shared.models";

type CustomerTaxFormProps = {
  initialValues: z.infer<typeof customerTaxValidator> & {
    taxExemptionCertificatePath?: string | null;
  };
  /** The first tax code whose country and state match the customer's address. */
  suggestedTaxCode?: { id: string; name: string } | null;
};

const CustomerTaxForm = ({
  initialValues,
  suggestedTaxCode
}: CustomerTaxFormProps) => {
  const { t } = useLingui();
  const taxExemptionReasonOptions = taxExemptionReasons.map((reason) => ({
    label: <Enumerable value={reason} />,
    value: reason
  }));
  const permissions = usePermissions();
  const { carbon } = useCarbon();
  const { company } = useUser();
  const companyId = company.id;
  const [certificatePath, setCertificatePath] = useState(
    initialValues.taxExemptionCertificatePath ?? ""
  );
  const [taxExempt, setTaxExempt] = useState(initialValues.taxExempt ?? false);
  const [taxCodeId, setTaxCodeId] = useState(initialValues.taxCodeId);
  const suggestedName = suggestedTaxCode?.name;

  const isDisabled = !permissions.has(Permissions.Sales.Customers.Edit);

  const onDrop = useCallback(
    async (acceptedFiles: File[]) => {
      const file = acceptedFiles[0];
      if (!file || !carbon) return;

      const fileExtension = file.name.split(".").pop();
      const fileName = `${companyId}/tax-certificates/${nanoid()}.${fileExtension}`;

      const result = await storage(carbon)
        .company(companyId)
        .upload(fileName, file);

      if (result.error) {
        toastError(t`Failed to upload certificate`, result.error);
      } else {
        setCertificatePath(result.data.path);
        toast.success(t`Certificate uploaded`);
      }
    },
    [carbon, companyId, t]
  );

  return (
    <ValidatedForm
      method="post"
      validator={customerTaxValidator}
      defaultValues={initialValues}
    >
      <Card>
        <CardHeader>
          <CardTitle>
            <Trans>Tax Information</Trans>
          </CardTitle>
        </CardHeader>
        <CardContent>
          <Hidden name="customerId" />
          <input
            type="hidden"
            name="taxExemptionCertificatePath"
            value={certificatePath}
          />
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-x-8 gap-y-4 w-full">
            <Input name="taxId" label={t`Tax ID`} />
            <Input name="vatNumber" label={t`VAT Number`} termId="vat-number" />
            {isEoriCountry(company.countryCode) ? (
              <Input name="eori" label={t`EORI`} termId="eori" />
            ) : (
              <div />
            )}
            <div className="flex flex-col gap-2">
              <TaxCode
                name="taxCodeId"
                label={t`Tax Code`}
                value={taxCodeId}
                onChange={(option) => setTaxCodeId(option?.value)}
              />
              {suggestedTaxCode && suggestedTaxCode.id !== taxCodeId && (
                <div>
                  <Button
                    variant="secondary"
                    size="sm"
                    isDisabled={isDisabled}
                    onClick={() => setTaxCodeId(suggestedTaxCode.id)}
                  >
                    <Trans>Use {suggestedName}</Trans>
                  </Button>
                </div>
              )}
            </div>
            <div className="col-span-2 max-md:hidden" />
            <div className="col-span-3 max-md:col-span-full">
              <Boolean
                name="taxExempt"
                label={t`Tax Exempt`}
                termId="tax-exempt"
                onChange={(value) => setTaxExempt(value)}
                bordered
              />
            </div>
            {taxExempt && (
              <>
                <Select
                  name="taxExemptionReason"
                  label={t`Exemption Reason`}
                  options={taxExemptionReasonOptions}
                  placeholder={t`Select Reason`}
                  isRequired
                />
                <Input
                  name="taxExemptionCertificateNumber"
                  label={t`Certificate Number`}
                />
              </>
            )}
          </div>
          {taxExempt && (
            <div className="mt-4 flex flex-col gap-2">
              <div className="flex items-center gap-2">
                <label className="text-xs font-medium text-muted-foreground">
                  <Trans>Exemption Certificate</Trans>
                </label>
                {certificatePath && (
                  <Button
                    variant="secondary"
                    size="sm"
                    leftIcon={<LuPaperclip />}
                    asChild
                  >
                    <a
                      href={`/file/preview/private/${certificatePath}`}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      <Trans>View Certificate</Trans>
                    </a>
                  </Button>
                )}
                {certificatePath && (
                  <Button
                    variant="secondary"
                    size="sm"
                    leftIcon={<LuTrash2 />}
                    isDisabled={isDisabled}
                    onClick={() => setCertificatePath("")}
                  >
                    <Trans>Remove</Trans>
                  </Button>
                )}
              </div>
              <FileDropzone
                onDrop={onDrop}
                accept={{
                  "application/pdf": [".pdf"],
                  "image/*": [".png", ".jpg", ".jpeg", ".heic", ".heif"]
                }}
                multiple={false}
              />
            </div>
          )}
        </CardContent>
        <CardFooter className="max-md:[&>*]:flex-1 max-md:[&>div>*]:flex-1 max-md:[&_button]:h-11">
          <HStack>
            <Submit isDisabled={isDisabled}>
              <Trans>Save</Trans>
            </Submit>
          </HStack>
        </CardFooter>
      </Card>
    </ValidatedForm>
  );
};

export default CustomerTaxForm;

// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { useCarbon } from "@carbon/auth";
import type { Database } from "@carbon/database";
import { Permissions } from "@carbon/database/access";
import {
  Boolean,
  DatePicker,
  Input,
  Number,
  ValidatedForm
} from "@carbon/form";
import type { JSONContent } from "@carbon/react";
import {
  Button,
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Combobox,
  HStack,
  Label,
  Loading,
  Modal,
  ModalBody,
  ModalContent,
  ModalDrawer,
  ModalDrawerBody,
  ModalDrawerContent,
  ModalDrawerFooter,
  ModalDrawerHeader,
  ModalDrawerProvider,
  ModalDrawerTitle,
  ModalFooter,
  ModalHeader,
  ModalTitle,
  Table,
  Tbody,
  Td,
  Th,
  Thead,
  Tr,
  toastError,
  useDisclosure,
  VStack
} from "@carbon/react";
import { Editor } from "@carbon/react/Editor";
import { INPUT_FORMAT } from "@carbon/utils/format";
import { Trans, useLingui } from "@lingui/react/macro";
import type { FileObject } from "@supabase/storage-js";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { LuDraftingCompass, LuHash, LuShapes, LuShield } from "react-icons/lu";
import { useFetcher, useLocation } from "react-router";
import type { z } from "zod";
import { Documents } from "~/components";
import { Enumerable } from "~/components/Enumerable";
import {
  CustomFormFields,
  Employee,
  Hidden,
  Submit,
  Supplier
} from "~/components/Form";
import { useGauges } from "~/components/Form/Gauge";
import { useImageUpload, usePermissions, useRouteData, useUser } from "~/hooks";
import { gaugeCalibrationRecordValidator } from "~/modules/quality/quality.models";
import type { Gauge } from "~/modules/quality/types";
import { GaugeRole } from "~/modules/quality/ui/Gauge/GaugeStatus";
import { path } from "~/utils/path";

type GaugeCalibrationRecordFormProps = {
  initialValues: z.infer<typeof gaugeCalibrationRecordValidator>;
  type?: "modal" | "drawer";
  files: FileObject[];
  open?: boolean;
  onClose?: () => void;
};

const GaugeCalibrationRecordForm = ({
  initialValues,
  open = true,
  files,
  type = "drawer",
  onClose
}: GaugeCalibrationRecordFormProps) => {
  const { t } = useLingui();
  const permissions = usePermissions();
  const fetcher = useFetcher<{}>();
  const location = useLocation();
  const isEditing = !location.pathname.includes("new");
  const isDisabled = isEditing
    ? !permissions.has(Permissions.Quality.Records.Edit)
    : !permissions.has(Permissions.Quality.Records.Create);

  const routeData = useRouteData<{
    companySettings: Database["public"]["Tables"]["companySettings"]["Row"];
  }>(path.to.authenticatedRoot);
  const isMetric = routeData?.companySettings?.useMetric ?? false;

  const gaugeSelectionModal = useDisclosure({
    defaultIsOpen: !initialValues.gaugeId
  });

  const { carbon } = useCarbon();
  const { company } = useUser();
  const { options: gaugeOptions, gaugeTypes } = useGauges();

  // The card shows the picked gauge: the record's own at first, then each pick.
  // Keyed by the gauge, so a slow answer for an earlier pick never shows.
  const [gaugeId, setGaugeId] = useState<string | null>(
    initialValues.gaugeId ?? null
  );
  const gauge = useQuery({
    queryKey: ["gauge-calibration-gauge", company.id, gaugeId],
    enabled: !!gaugeId,
    queryFn: async (): Promise<Gauge> => {
      const { data, error } = await carbon
        .from("gauges")
        .select("*")
        .eq("id", gaugeId ?? "")
        .single();
      if (error) throw error;
      return data;
    },
    retry: false,
    refetchOnWindowFocus: false
  });
  const selectedGauge = gaugeId ? (gauge.data ?? null) : null;
  const loading = gauge.isFetching;
  useEffect(() => {
    if (gauge.isError) toastError(t`Gauge not found`, gauge.error);
  }, [gauge.isError, gauge.error, t]);

  const [notes, setNotes] = useState<JSONContent>(
    (JSON.parse(initialValues?.notes ?? {}) as JSONContent) ?? {}
  );
  const [numAttempts, setNumAttempts] = useState<number>(
    initialValues?.calibrationAttempts?.length || 0
  );

  const addAttempt = () =>
    setNumAttempts((old) => {
      return old + 1;
    });

  const removeAttempt = () =>
    setNumAttempts((old) => {
      return Math.max(0, old - 1);
    });

  const onUploadImage = useImageUpload("parts");

  return (
    <ModalDrawerProvider type={type}>
      <ModalDrawer
        open={open}
        onOpenChange={(open) => {
          if (!open && onClose) onClose();
        }}
      >
        <ModalDrawerContent>
          <ValidatedForm
            method="post"
            validator={gaugeCalibrationRecordValidator}
            defaultValues={initialValues}
            fetcher={fetcher}
            action={
              isEditing
                ? path.to.gaugeCalibrationRecord(initialValues.id!)
                : path.to.newGaugeCalibrationRecord
            }
            className="flex flex-col h-full"
          >
            <ModalDrawerHeader>
              <ModalDrawerTitle>
                {isEditing
                  ? t`Edit Gauge Calibration Record`
                  : t`New Gauge Calibration Record`}
              </ModalDrawerTitle>
            </ModalDrawerHeader>
            <ModalDrawerBody>
              <Hidden name="id" />
              <Hidden name="type" value={type} />
              <Hidden name="notes" value={JSON.stringify(notes)} />

              <VStack spacing={4}>
                <Card>
                  <Loading isLoading={loading}>
                    <HStack className="w-full justify-between">
                      <CardHeader>
                        <CardTitle>
                          {selectedGauge?.gaugeId ?? t`No Gauge Selected`}
                        </CardTitle>
                        {selectedGauge?.description && (
                          <CardDescription>
                            {selectedGauge.description}
                          </CardDescription>
                        )}
                        <Hidden
                          name="gaugeId"
                          value={
                            selectedGauge?.id ?? initialValues.gaugeId ?? ""
                          }
                        />
                      </CardHeader>
                      <CardAction>
                        <Button
                          leftIcon={<LuDraftingCompass />}
                          variant="secondary"
                          onClick={gaugeSelectionModal.onOpen}
                        >
                          <Trans>Select Gauge</Trans>
                        </Button>
                      </CardAction>
                    </HStack>
                    <CardContent>
                      <VStack>
                        {selectedGauge && (
                          <div className="w-full space-y-2 text-xs">
                            <div className="flex flex-col gap-4 py-2">
                              {selectedGauge.modelNumber && (
                                <div className="flex items-center gap-2">
                                  <LuHash className="text-muted-foreground" />
                                  <span className="font-medium">
                                    <Trans>Model Number:</Trans>
                                  </span>
                                  <span>
                                    {selectedGauge.modelNumber || "N/A"}
                                  </span>
                                </div>
                              )}
                              {selectedGauge.serialNumber && (
                                <div className="flex items-center gap-2">
                                  <LuHash className="text-muted-foreground" />
                                  <span className="font-medium">
                                    <Trans>Serial Number:</Trans>
                                  </span>
                                  <span>
                                    {selectedGauge.serialNumber || "N/A"}
                                  </span>
                                </div>
                              )}
                            </div>
                            <div className="flex flex-col gap-4">
                              <div className="flex items-center gap-2">
                                <LuShield className="text-muted-foreground" />
                                <span className="font-medium">
                                  <Trans>Role:</Trans>
                                </span>
                                <GaugeRole role={selectedGauge.gaugeRole} />
                              </div>
                              <div className="flex items-center gap-2">
                                <LuShapes className="text-muted-foreground" />
                                <span className="font-medium">
                                  <Trans>Type:</Trans>
                                </span>
                                <Enumerable
                                  value={
                                    gaugeTypes.find(
                                      (type) =>
                                        type.id === selectedGauge.gaugeTypeId
                                    )?.name ?? null
                                  }
                                />
                              </div>
                            </div>
                          </div>
                        )}
                      </VStack>
                    </CardContent>
                  </Loading>
                </Card>
                <DatePicker name="dateCalibrated" label={t`Date Calibrated`} />
                <Supplier
                  name="supplierId"
                  label={t`Calibration Supplier`}
                  isOptional
                />
                <Boolean
                  name="requiresAction"
                  label={t`Requires Action`}
                  termId="calibration-requires-action"
                  bordered
                />
                <Boolean
                  name="requiresAdjustment"
                  label={t`Requires Adjustment`}
                  termId="calibration-requires-adjustment"
                  bordered
                />
                <Boolean
                  name="requiresRepair"
                  label={t`Requires Repair`}
                  termId="calibration-requires-repair"
                  bordered
                />
                <Number
                  name="temperature"
                  label={t`Temperature`}
                  formatOptions={{
                    maximumFractionDigits: 2,
                    style: "unit",
                    unit: isMetric ? "celsius" : "fahrenheit"
                  }}
                />
                <Number
                  name="humidity"
                  label={t`Humidity`}
                  formatOptions={INPUT_FORMAT.percent}
                />
                <Input
                  name="measurementStandard"
                  label={t`Measurement Standard`}
                  termId="calibration-measurement-standard"
                />
                <span className="text-xs font-medium text-muted-foreground">
                  <Trans>Calibration Attempts</Trans>
                </span>
                <Card className="flex-grow px-0">
                  <Table>
                    {/* Each cell's field shows its own label; the header row
                        names the columns for assistive technology. */}
                    <Thead className="sr-only">
                      <Tr>
                        <Th>
                          <Trans>Reference</Trans>
                        </Th>
                        <Th>
                          <Trans>Actual</Trans>
                        </Th>
                      </Tr>
                    </Thead>
                    <Tbody>
                      {Array.from({ length: numAttempts }).map((_, index) => (
                        <Tr key={index}>
                          <Td>
                            <Number
                              name={`calibrationAttempts[${index}].reference`}
                              label={t`Reference`}
                            />
                          </Td>
                          <Td>
                            <Number
                              name={`calibrationAttempts[${index}].actual`}
                              label={t`Actual`}
                            />
                          </Td>
                        </Tr>
                      ))}
                      <Tr>
                        <Td colSpan={2} className="text-right">
                          <Button onClick={addAttempt} className="mr-2">
                            <Trans>Add</Trans>
                          </Button>
                          {numAttempts > 0 ? (
                            <Button
                              onClick={removeAttempt}
                              variant="destructive"
                            >
                              <Trans>Remove</Trans>
                            </Button>
                          ) : null}
                        </Td>
                      </Tr>
                    </Tbody>
                  </Table>
                </Card>
                <Employee name="approvedBy" label={t`Approved By`} />
                <div className="flex flex-col gap-2 w-full">
                  <Label>
                    <Trans>Notes</Trans>
                  </Label>
                  <Editor
                    label={t`Notes`}
                    initialValue={notes}
                    onUpload={onUploadImage}
                    onChange={(value) => {
                      setNotes(value);
                    }}
                    className="[&_.is-empty]:text-muted-foreground min-h-[120px] py-3 px-4 border rounded-md w-full"
                  />
                </div>
                <CustomFormFields table="gaugeCalibrationRecord" />
                <Documents
                  files={files}
                  sourceDocument="Gauge Calibration Record"
                  sourceDocumentId={initialValues.id}
                  writeBucket="quality"
                  writePage="quality.records"
                />
              </VStack>
            </ModalDrawerBody>
            <ModalDrawerFooter>
              <HStack>
                {onClose && (
                  <Button size="md" variant="solid" onClick={onClose}>
                    <Trans>Cancel</Trans>
                  </Button>
                )}
                <Submit isDisabled={isDisabled}>
                  <Trans>Save</Trans>
                </Submit>
              </HStack>
            </ModalDrawerFooter>
          </ValidatedForm>
        </ModalDrawerContent>
      </ModalDrawer>
      <Modal
        open={gaugeSelectionModal.isOpen}
        onOpenChange={(open) => {
          if (!open) gaugeSelectionModal.onClose();
        }}
      >
        <ModalContent>
          <ModalHeader>
            <ModalTitle>
              <Trans>Select Gauge</Trans>
            </ModalTitle>
          </ModalHeader>
          <ModalBody>
            <VStack className="w-full">
              <div className="w-full">
                <Combobox
                  aria-label={t`Gauge`}
                  options={gaugeOptions}
                  onChange={(value) => {
                    setGaugeId(value);
                    gaugeSelectionModal.onClose();
                  }}
                  value={
                    selectedGauge?.id ?? initialValues.gaugeId ?? undefined
                  }
                  size="lg"
                />
              </div>
            </VStack>
            <ModalFooter>
              <Button
                variant="secondary"
                onClick={() => {
                  if (
                    selectedGauge &&
                    selectedGauge.id !== initialValues.gaugeId
                  ) {
                    setGaugeId(initialValues.gaugeId ?? null);
                  } else {
                    setGaugeId(null);
                  }
                  gaugeSelectionModal.onClose();
                }}
              >
                <Trans>Cancel</Trans>
              </Button>
              <Button onClick={gaugeSelectionModal.onClose}>
                <Trans>Confirm</Trans>
              </Button>
            </ModalFooter>
          </ModalBody>
        </ModalContent>
      </Modal>
    </ModalDrawerProvider>
  );
};

export default GaugeCalibrationRecordForm;

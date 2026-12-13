// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  Boolean as BooleanField,
  Input,
  Password,
  Select,
  Submit,
  ValidatedForm
} from "@carbon/form";
import type { PrinterRoute } from "@carbon/printing";
import { printerRouteValidator } from "@carbon/printing";
import { useAction } from "@carbon/query";
import {
  Button,
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuIcon,
  DropdownMenuItem,
  DropdownMenuTrigger,
  HStack,
  IconButton,
  MENU_ITEM_SHORTCUTS,
  Modal,
  ModalBody,
  ModalContent,
  ModalFooter,
  ModalHeader,
  ModalTitle,
  toast,
  useDisclosure
} from "@carbon/react";
import {
  DEFAULT_LABEL_DPI,
  getLabelSizeLabel,
  type LabelDpi,
  labelDpis,
  labelSizes
} from "@carbon/utils/labels";
import { Trans, useLingui } from "@lingui/react/macro";
import { useMemo, useState } from "react";
import {
  LuEllipsisVertical,
  LuPencil,
  LuPlay,
  LuPlus,
  LuTrash
} from "react-icons/lu";
import { Empty } from "~/components";
import ConfirmDelete from "~/components/Modals/ConfirmDelete";
import { path } from "~/utils/path";

/** A select's value is a string; `printerRouteValidator` reads it back as a dpi. */
function dpiFieldValue(dpi: LabelDpi): LabelDpi {
  return String(dpi) as unknown as LabelDpi;
}

export function getMediaSizeLabel(mediaSizeId: string): string {
  const size = labelSizes.find((s) => s.id === mediaSizeId);
  return size ? getLabelSizeLabel(size) : mediaSizeId;
}

export function PrintersCard({
  printerRoutes
}: {
  printerRoutes: PrinterRoute[];
}) {
  const { t } = useLingui();
  const printerDisclosure = useDisclosure();
  // The printer being edited; null while adding a new one.
  const [printerToEdit, setPrinterToEdit] = useState<PrinterRoute | null>(null);
  const routeFetcher = useAction({
    onSuccess: ({ data }) => {
      if (!data) return;
      if ("created" in data) {
        toast.success(
          data.created ? t`Printer route created` : t`Printer route updated`
        );
        printerDisclosure.onClose();
      } else {
        toast.success(t`Test label sent to printer`);
      }
    }
  });

  const formatOptions = [
    { value: "zpl", label: t`ZPL (Thermal Label)` },
    { value: "pdf", label: t`PDF (Document)` }
  ];

  const deletePrinterDisclosure = useDisclosure();
  const [printerToDelete, setPrinterToDelete] = useState<{
    id: string;
    name: string;
  } | null>(null);

  // ZPL printers can only print thermal sizes; PDF printers can print any size
  const [selectedFormat, setSelectedFormat] = useState<"zpl" | "pdf">("zpl");
  const mediaSizeOptions = useMemo(
    () =>
      labelSizes
        .filter((s) => (selectedFormat === "zpl" ? Boolean(s.zpl) : true))
        .map((s) => ({ value: s.id, label: getLabelSizeLabel(s) })),
    [selectedFormat]
  );
  const dpiOptions = labelDpis.map((dpi) => ({
    value: String(dpi),
    label: t`${dpi} dpi`
  }));

  return (
    <>
      <Card>
        <HStack className="w-full justify-between items-start max-md:flex-col max-md:items-stretch max-md:gap-0">
          <CardHeader>
            <CardTitle>
              <Trans>Printers</Trans>
            </CardTitle>
            <CardDescription>
              <Trans>Physical printers available for assignment.</Trans>
            </CardDescription>
          </CardHeader>
          <CardAction className="py-6 max-md:pt-0 max-md:pb-4 max-md:px-4">
            <Button
              leftIcon={<LuPlus />}
              onClick={() => {
                setPrinterToEdit(null);
                setSelectedFormat("zpl");
                printerDisclosure.onOpen();
              }}
            >
              <Trans>Add Printer</Trans>
            </Button>
          </CardAction>
        </HStack>
        <CardContent>
          {printerRoutes.length > 0 ? (
            <div className="flex flex-col gap-2">
              {printerRoutes.map((route) => (
                <div
                  key={route.id}
                  className="flex items-center justify-between rounded-lg border border-border p-3"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <span className="text-sm font-medium">{route.name}</span>
                    <span className="text-xs text-muted-foreground uppercase">
                      {route.format}
                    </span>
                    {route.mediaSizeId && (
                      <span className="text-xs text-muted-foreground">
                        {getMediaSizeLabel(route.mediaSizeId)}
                      </span>
                    )}
                    {route.format === "zpl" && (
                      <span className="text-xs text-muted-foreground">
                        <Trans>{route.dpi} dpi</Trans>
                      </span>
                    )}
                    <span className="text-xs text-muted-foreground font-mono truncate max-w-[300px]">
                      {route.printerUrl}
                    </span>
                  </div>
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <IconButton
                        aria-label={t`More`}
                        icon={<LuEllipsisVertical />}
                        variant="ghost"
                        size="sm"
                      />
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                      <DropdownMenuItem
                        shortcut={MENU_ITEM_SHORTCUTS.edit}
                        onSelect={() => {
                          setPrinterToEdit(route);
                          setSelectedFormat(route.format);
                          printerDisclosure.onOpen();
                        }}
                      >
                        <DropdownMenuIcon icon={<LuPencil />} />
                        <Trans>Edit</Trans>
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        onSelect={() =>
                          routeFetcher.submit(
                            { intent: "testPrint", routeId: route.id },
                            { method: "POST" }
                          )
                        }
                      >
                        <DropdownMenuIcon icon={<LuPlay />} />
                        <Trans>Test</Trans>
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        shortcut={MENU_ITEM_SHORTCUTS.delete}
                        destructive
                        onSelect={() => {
                          setPrinterToDelete({
                            id: route.id,
                            name: route.name
                          });
                          deletePrinterDisclosure.onOpen();
                        }}
                      >
                        <DropdownMenuIcon icon={<LuTrash />} />
                        <Trans>Delete</Trans>
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                </div>
              ))}
            </div>
          ) : (
            <Empty>
              <p className="text-sm text-muted-foreground mt-10">
                <Trans>
                  No printers configured. Click "Add Printer" to create one.
                </Trans>
              </p>
            </Empty>
          )}
        </CardContent>
      </Card>

      <Modal
        open={printerDisclosure.isOpen}
        onOpenChange={(open) => {
          if (!open) printerDisclosure.onClose();
        }}
      >
        <ModalContent size="large">
          <ValidatedForm
            method="post"
            validator={printerRouteValidator}
            fetcher={routeFetcher}
            defaultValues={
              printerToEdit
                ? {
                    id: printerToEdit.id,
                    locationId: printerToEdit.locationId ?? undefined,
                    name: printerToEdit.name,
                    format: printerToEdit.format,
                    mediaSizeId: printerToEdit.mediaSizeId ?? undefined,
                    dpi: dpiFieldValue(printerToEdit.dpi),
                    printerUrl: printerToEdit.printerUrl
                  }
                : { format: "zpl", dpi: dpiFieldValue(DEFAULT_LABEL_DPI) }
            }
            className="flex flex-col h-full"
          >
            <input type="hidden" name="intent" value="upsertRoute" />
            {printerToEdit && (
              <>
                <input type="hidden" name="id" value={printerToEdit.id} />
                <input
                  type="hidden"
                  name="locationId"
                  value={printerToEdit.locationId ?? ""}
                />
              </>
            )}
            <ModalHeader>
              <ModalTitle>
                {printerToEdit ? (
                  <Trans>Edit Printer</Trans>
                ) : (
                  <Trans>Add Printer</Trans>
                )}
              </ModalTitle>
            </ModalHeader>
            <ModalBody>
              <div className="flex flex-col gap-4">
                <div className="grid grid-cols-1 gap-4">
                  <Input
                    name="name"
                    label={t`Name`}
                    placeholder={t`e.g. Zebra 2x1`}
                  />
                  <Select
                    name="format"
                    label={t`Format`}
                    options={formatOptions}
                    onChange={(option) => {
                      if (option?.value === "zpl" || option?.value === "pdf") {
                        setSelectedFormat(option.value);
                      }
                    }}
                  />

                  <Select
                    name="mediaSizeId"
                    label={t`Media Size`}
                    options={mediaSizeOptions}
                    isOptional={selectedFormat === "pdf"}
                    placeholder={
                      selectedFormat === "pdf"
                        ? t`None (full page)`
                        : t`Select a label size`
                    }
                  />
                  {/* Left out for a PDF printer, so saving one keeps its dpi. */}
                  {selectedFormat === "zpl" && (
                    <Select
                      name="dpi"
                      label={t`DPI`}
                      helperText={t`Dots per inch. Custom templates print at 203 dpi; QR codes can print smaller at 300 and 600 dpi.`}
                      options={dpiOptions}
                      isOptional={false}
                    />
                  )}
                  <Input
                    name="printerUrl"
                    label={t`Printer URL`}
                    placeholder="https://pbx-XXXX.pbxz.cloud/api/v1/print/..."
                  />
                  <Password
                    name="apiKey"
                    label={t`API Key`}
                    placeholder={
                      printerToEdit?.hasApiKey
                        ? t`Saved. Leave blank to keep it`
                        : t`Optional`
                    }
                    autoComplete="new-password"
                  />
                  {printerToEdit?.hasApiKey && (
                    <BooleanField
                      name="removeApiKey"
                      label={t`Remove API key`}
                    />
                  )}
                </div>
              </div>
            </ModalBody>
            <ModalFooter>
              <HStack>
                <Button
                  size="md"
                  variant="solid"
                  onClick={printerDisclosure.onClose}
                >
                  <Trans>Cancel</Trans>
                </Button>
                <Submit>
                  {printerToEdit ? (
                    <Trans>Save</Trans>
                  ) : (
                    <Trans>Add Printer</Trans>
                  )}
                </Submit>
              </HStack>
            </ModalFooter>
          </ValidatedForm>
        </ModalContent>
      </Modal>

      {printerToDelete && (
        <ConfirmDelete
          action={path.to.deletePrinterRoute(printerToDelete.id)}
          isOpen={deletePrinterDisclosure.isOpen}
          name={printerToDelete.name}
          text={t`Are you sure you want to delete the printer "${printerToDelete.name}"? Any assignments referencing this printer will be cleared. This cannot be undone.`}
          onCancel={() => {
            deletePrinterDisclosure.onClose();
          }}
          onSubmit={() => {
            deletePrinterDisclosure.onClose();
          }}
        />
      )}
    </>
  );
}

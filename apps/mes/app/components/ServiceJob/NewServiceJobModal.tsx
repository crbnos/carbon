// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { useCarbon } from "@carbon/auth";
import {
  Combobox,
  Hidden,
  Select,
  Submit,
  TextArea,
  ValidatedForm
} from "@carbon/form";
import { cachedApiQuery } from "@carbon/query/cache";
import {
  Button,
  HStack,
  Input,
  InputGroup,
  InputRightElement,
  Label,
  Modal,
  ModalBody,
  ModalContent,
  ModalDescription,
  ModalFooter,
  ModalHeader,
  ModalTitle,
  Spinner,
  VStack
} from "@carbon/react";
import { suggestCoverage } from "@carbon/utils/service-job";
import { Trans, useLingui } from "@lingui/react/macro";
import { useEffect, useRef, useState } from "react";
import { LuCheck, LuQrCode } from "react-icons/lu";
import { useFetcher } from "react-router";
import { useUser } from "#/hooks";
import {
  serviceCoverages,
  serviceJobNewValidator,
  serviceWorkSites
} from "#/services/models";
import { path } from "#/utils/path";
import {
  CoverageBadge,
  useCoverageLabels,
  useWorkSiteLabels,
  WarrantyBadge
} from "./ServiceJobStatus";

/** A sold customer asset or a unit On Rent (`routes/api+/service-units.ts`). */
type ScannedUnit = {
  id: string;
  assetType: "Sale" | "Rental";
  customerId: string;
  customerName: string | null;
  serialNumber: string | null;
  itemName: string | null;
  itemReadableIdWithRevision: string | null;
  laborWarrantyEndDate: string | null;
  partsWarrantyEndDate: string | null;
  rentalAgreementReadableId: string | null;
};

type Lookup =
  | { state: "idle" }
  | { state: "loading" }
  | { state: "failed" }
  | { state: "none"; serial: string }
  | { state: "found"; assets: ScannedUnit[] };

/**
 * MES → Service → New Job. The technician scans the unit's serial: a customer
 * asset brings its customer, item and warranty, and suggests the coverage; a
 * unit out on rent brings its rental agreement's customer and item.
 * Without one, they pick the customer. The job opens In Progress with their
 * clock running (`service.new.tsx`).
 */
export function NewServiceJobModal({
  today,
  open = true,
  onClose
}: {
  /** The company's day, `YYYY-MM-DD`: the warranty is read on it. */
  today: string;
  open?: boolean;
  onClose: () => void;
}) {
  return (
    <Modal
      open={open}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <ModalContent>
        <NewServiceJobBody today={today} onClose={onClose} />
      </ModalContent>
    </Modal>
  );
}

function NewServiceJobBody({
  today,
  onClose
}: {
  today: string;
  onClose: () => void;
}) {
  const { t } = useLingui();
  const { carbon } = useCarbon();
  const { company } = useUser();
  const fetcher = useFetcher<{ id?: string }>();
  const coverageLabels = useCoverageLabels();
  const workSiteLabels = useWorkSiteLabels();

  const [serial, setSerial] = useState("");
  const [lookup, setLookup] = useState<Lookup>({ state: "idle" });
  const [assetId, setAssetId] = useState<string | null>(null);
  const [customers, setCustomers] = useState<
    { value: string; label: string }[]
  >([]);
  const [customersLoading, setCustomersLoading] = useState(true);
  // Enter, then the blur that follows, must not look the same serial up twice.
  const lastScanned = useRef("");

  useEffect(() => {
    if (!carbon) return;
    let cancelled = false;
    carbon
      .from("customer")
      .select("id, name")
      .eq("companyId", company.id)
      .order("name")
      .then(({ data }) => {
        if (cancelled) return;
        setCustomers(
          (data ?? []).map((customer) => ({
            value: customer.id,
            label: customer.name
          }))
        );
        setCustomersLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [carbon, company.id]);

  // The scan tab of MaintenanceAddPartModal, then the unit that has the
  // serial: a sold customer asset or a unit on rent. A tracked entity's raw id
  // also works.
  const findAsset = async (value: string) => {
    const scanned = value.trim();
    if (scanned === lastScanned.current) return;
    lastScanned.current = scanned;
    setAssetId(null);
    if (!scanned) {
      setLookup({ state: "idle" });
      return;
    }
    setLookup({ state: "loading" });
    let found: ScannedUnit[];
    try {
      // Fresh each scan: the office may register or deliver the unit meanwhile.
      found = await cachedApiQuery<ScannedUnit[]>(
        path.to.serviceUnits(scanned),
        { staleTime: 0 }
      );
    } catch {
      // Let the next Enter or blur look the same serial up again.
      lastScanned.current = "";
      setLookup({ state: "failed" });
      return;
    }
    if (found.length === 0) {
      setLookup({ state: "none", serial: scanned });
      return;
    }
    setLookup({ state: "found", assets: found });
    if (found.length === 1) setAssetId(found[0].id);
  };

  const assets = lookup.state === "found" ? lookup.assets : [];
  const asset = assets.find((a) => a.id === assetId) ?? null;
  const isRental = asset?.assetType === "Rental";
  const suggested = asset ? suggestCoverage(asset, today) : "Billable";
  const isSubmitting = fetcher.state !== "idle";

  return (
    <>
      {/* Keyed by the asset, so its customer and suggested coverage become
            the form's defaults when a scan finds it. */}
      <ValidatedForm
        key={asset?.id ?? "no-asset"}
        method="post"
        action={path.to.newServiceJob}
        validator={serviceJobNewValidator}
        fetcher={fetcher}
        defaultValues={{
          customerAssetId: asset && !isRental ? asset.id : "",
          rentalAgreementLineId: isRental ? asset.id : "",
          customerId: asset?.customerId ?? "",
          problem: "",
          workSite: "Customer Site",
          coverage: suggested
        }}
      >
        <ModalHeader>
          <ModalTitle>
            <Trans>New Service Job</Trans>
          </ModalTitle>
          <ModalDescription>
            <Trans>The job opens with your clock running.</Trans>
          </ModalDescription>
        </ModalHeader>
        {/* Outside the stack: an empty field would take a spaced row. */}
        <Hidden
          name="customerAssetId"
          value={asset && !isRental ? asset.id : ""}
        />
        <Hidden name="rentalAgreementLineId" value={isRental ? asset.id : ""} />
        {asset && <Hidden name="customerId" value={asset.customerId} />}
        <ModalBody>
          <VStack spacing={4}>
            <div className="flex w-full flex-col gap-1">
              <Label htmlFor="serviceJobSerial">
                <Trans>Serial</Trans>
              </Label>
              <InputGroup>
                <Input
                  id="serviceJobSerial"
                  size="lg"
                  autoFocus
                  placeholder={t`Scan or enter a serial`}
                  value={serial}
                  onChange={(event) => setSerial(event.target.value)}
                  onKeyDown={(event) => {
                    // A scanner ends with Enter: look the serial up, do
                    // not submit the form.
                    if (event.key === "Enter") {
                      event.preventDefault();
                      findAsset(serial);
                    }
                  }}
                  onBlur={() => findAsset(serial)}
                />
                <InputRightElement className="pl-2">
                  {lookup.state === "loading" ? (
                    <Spinner />
                  ) : asset ? (
                    <LuCheck className="text-emerald-500" />
                  ) : (
                    <LuQrCode />
                  )}
                </InputRightElement>
              </InputGroup>
              {lookup.state === "failed" && (
                <span className="text-xs text-destructive">
                  <Trans>The serial lookup failed. Try again.</Trans>
                </span>
              )}
              {lookup.state === "none" && (
                <span className="text-xs text-muted-foreground">
                  <Trans>
                    No customer asset has the serial {lookup.serial}. Choose the
                    customer.
                  </Trans>
                </span>
              )}
            </div>

            {assets.length > 1 && (
              <div className="flex w-full flex-col gap-2">
                <span className="text-xs text-muted-foreground">
                  <Trans>More than one unit has this serial. Choose one.</Trans>
                </span>
                {assets.map((option) => (
                  <Button
                    key={option.id}
                    type="button"
                    size="lg"
                    variant={option.id === assetId ? "primary" : "secondary"}
                    className="justify-start"
                    onClick={() => setAssetId(option.id)}
                  >
                    <span className="truncate">
                      {option.itemName} · {option.customerName}
                    </span>
                  </Button>
                ))}
              </div>
            )}

            {asset && (
              <div className="flex w-full flex-col gap-2 rounded-lg border border-border p-3">
                <span className="text-base font-semibold truncate">
                  {asset.customerName}
                </span>
                <span className="text-sm text-muted-foreground truncate">
                  {[asset.itemName, asset.serialNumber]
                    .filter(Boolean)
                    .join(" · ")}
                </span>
                <HStack spacing={2} className="flex-wrap">
                  {isRental ? (
                    <span className="text-xs text-muted-foreground">
                      <Trans>Rental</Trans> {asset.rentalAgreementReadableId}
                    </span>
                  ) : (
                    <WarrantyBadge asset={asset} today={today} />
                  )}
                  <span className="text-xs text-muted-foreground">
                    <Trans>Suggested coverage</Trans>
                  </span>
                  <CoverageBadge coverage={suggested} />
                </HStack>
              </div>
            )}

            {!asset && (
              <Combobox
                name="customerId"
                label={t`Customer`}
                size="lg"
                isLoading={customersLoading}
                options={customers}
                placeholder={t`Select a customer`}
              />
            )}
            <TextArea name="problem" label={t`Problem`} size="lg" />
            <div className="grid w-full grid-cols-1 gap-x-8 gap-y-4 md:grid-cols-2">
              <Select
                name="workSite"
                label={t`Work Site`}
                size="lg"
                options={serviceWorkSites.map((workSite) => ({
                  value: workSite,
                  label: workSiteLabels[workSite]
                }))}
              />
              <Select
                name="coverage"
                label={t`Coverage`}
                size="lg"
                options={serviceCoverages.map((coverage) => ({
                  value: coverage,
                  label: coverageLabels[coverage]
                }))}
              />
            </div>
          </VStack>
        </ModalBody>
        <ModalFooter>
          <Button size="lg" variant="secondary" onClick={onClose}>
            <Trans>Cancel</Trans>
          </Button>
          <Submit
            size="lg"
            isDisabled={isSubmitting || lookup.state === "loading"}
            isLoading={isSubmitting}
          >
            <Trans>Start Job</Trans>
          </Submit>
        </ModalFooter>
      </ValidatedForm>
    </>
  );
}

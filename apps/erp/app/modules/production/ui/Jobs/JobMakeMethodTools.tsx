// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { useCarbon } from "@carbon/auth";
import { Permissions } from "@carbon/database/access";
import { ValidatedForm } from "@carbon/form";
import { useAction, useLoaderQuery } from "@carbon/query";
import {
  Alert,
  AlertTitle,
  Badge,
  Button,
  Checkbox,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
  cn,
  HStack,
  Menubar,
  MenubarItem,
  Modal,
  ModalBody,
  ModalContent,
  ModalDescription,
  ModalFooter,
  ModalHeader,
  ModalTitle,
  PrefetchLink,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  toast,
  useDisclosure,
  useMount,
  VStack
} from "@carbon/react";
import { Trans, useLingui } from "@lingui/react/macro";
import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import {
  LuBlocks,
  LuChevronRight,
  LuCirclePlay,
  LuGitBranch,
  LuGitFork,
  LuGitMerge,
  LuSettings,
  LuTriangleAlert
} from "react-icons/lu";
import { RiProgress4Line } from "react-icons/ri";
import { useLocation, useParams } from "react-router";
import { PrintButton } from "~/components";
import { ConfiguratorModal } from "~/components/Configurator/ConfiguratorForm";
import {
  Combobox,
  Hidden,
  Item,
  SelectControlled,
  Submit,
  useConfigurableItems
} from "~/components/Form";
import { RecordAction } from "~/components/Layout/RecordHeader";
import type { Tree } from "~/components/TreeView";
import { usePermissions, useRouteData, useUser } from "~/hooks";
import { getConfigurationParameters } from "~/modules/items/items.utils";
import type {
  ConfigurationParameter,
  ConfigurationParameterGroup
} from "~/modules/items/types";
import { getLinkToItemDetails } from "~/modules/items/ui/Item/ItemForm";
import MakeMethodVersionStatus from "~/modules/items/ui/Item/MakeMethodVersionStatus";
import { methodVersionName } from "~/modules/items/ui/MethodEditor/version-name";
import { getJobMethodValidator } from "~/modules/production/production.models";
import type { Job, JobMakeMethod, JobMethod } from "~/modules/production/types";
import { QuoteLineMethodForm } from "~/modules/sales/ui/Quotes/QuoteLineMethodForm";
import type { MethodItemType } from "~/modules/shared/types";
import { path } from "~/utils/path";

const JobMakeMethodTools = ({ makeMethod }: { makeMethod?: JobMakeMethod }) => {
  const permissions = usePermissions();
  const { t } = useLingui();
  const { jobId, methodId } = useParams();
  if (!jobId) throw new Error("jobId not found");

  // Get Method and Save Method. Save still answers `{ error }` itself.
  const fetcher = useAction<{ error: string | { message: string } | null }>({
    onError: (data) => {
      const message =
        typeof data?.error === "string" ? data.error : data?.error?.message;
      if (message) toast.error(message);
    }
  });
  const routeData = useRouteData<{
    job: Job;
    method: Tree<JobMethod>;
  }>(path.to.job(jobId));

  const materialRouteData = useRouteData<{
    makeMethod: JobMakeMethod;
  }>(path.to.jobMakeMethod(jobId, methodId!));

  const itemId =
    materialRouteData?.makeMethod?.itemId ?? routeData?.job?.itemId;
  const itemType =
    materialRouteData?.makeMethod?.itemType ?? routeData?.job?.itemType;

  const itemLink =
    itemType && itemId
      ? getLinkToItemDetails(itemType as MethodItemType, itemId)
      : null;

  const isDisabled = ["Completed", "Cancelled", "In Progress"].includes(
    routeData?.job?.status ?? ""
  );

  const { pathname } = useLocation();

  const methodTree = routeData?.method;
  const hasMethods = methodTree?.children && methodTree.children.length > 0;

  const isGetMethodLoading =
    fetcher.state !== "idle" &&
    fetcher.formAction === path.to.jobMethodGet &&
    !fetcher.formData?.get("configuration");
  const isConfigureLoading =
    fetcher.state !== "idle" &&
    fetcher.formAction === path.to.jobMethodGet &&
    !!fetcher.formData?.get("configuration");
  const isSaveMethodLoading =
    fetcher.state !== "idle" && fetcher.formAction === path.to.jobMethodSave;

  const [includeInactive, setIncludeInactive] = useState<
    boolean | "indeterminate"
  >(true);

  const getMethodModal = useDisclosure();
  const saveMethodModal = useDisclosure();
  const [hasMethodParts, setHasMethodParts] = useState(true);

  const isJobDetails = pathname === path.to.jobDetails(jobId);
  const isJobMethod =
    isJobDetails || pathname === path.to.jobMethod(jobId, methodId!);
  const isJobMakeMethod =
    methodId && pathname === path.to.jobMakeMethod(jobId, methodId);

  const { carbon } = useCarbon();

  const configureSelectModal = useDisclosure();
  const configuratorModal = useDisclosure();

  // State for configurable items
  const configurableItemIds = useConfigurableItems();
  const [selectedConfigureItemId, setSelectedConfigureItemId] = useState<
    string | null
  >(null);
  const [configurationParameters, setConfigurationParameters] = useState<{
    groups: ConfigurationParameterGroup[];
    parameters: ConfigurationParameter[];
  }>({ groups: [], parameters: [] });

  const handleConfigureItemSelect = async (itemId: string | null) => {
    if (!itemId || !carbon) return;

    setSelectedConfigureItemId(itemId);

    // Fetch configuration parameters for the selected item
    const params = await getConfigurationParameters(carbon, itemId, companyId);
    setConfigurationParameters(params);

    configureSelectModal.onClose();
    configuratorModal.onOpen();
  };

  const saveConfiguration = async (configuration: Record<string, any>) => {
    configuratorModal.onClose();
    const sourceId = selectedConfigureItemId;
    setSelectedConfigureItemId(null);
    fetcher.submit(
      {
        type: "item",
        targetId: jobId,
        sourceId,
        configuration: JSON.stringify(configuration),
        billOfMaterial: "on",
        billOfProcess: "on",
        parameters: "on",
        tools: "on",
        steps: "on",
        workInstructions: "on"
      },
      {
        method: "post",
        action: path.to.jobMethodGet
      }
    );
  };

  const {
    company: { id: companyId }
  } = useUser();
  const [makeMethods, setMakeMethods] = useState<
    { label: JSX.Element; value: string }[]
  >([]);
  const [selectedMakeMethod, setSelectedMakeMethod] = useState<string | null>(
    null
  );

  const getMakeMethods = async (itemId: string) => {
    setMakeMethods([]);
    setSelectedMakeMethod(null);
    if (!carbon) return;
    const { data, error } = await carbon
      .from("makeMethod")
      .select("id, version, versionLabel, status")
      .eq("itemId", itemId)
      .eq("companyId", companyId)
      .order("version", { ascending: false });

    if (error) {
      toast.error(error.message);
    }

    // Only Draft versions can be overwritten - Active and Archived are read-only
    const availableVersions =
      data?.filter(({ status }) => status === "Draft") ?? [];

    setMakeMethods(
      availableVersions.map(({ id, versionLabel, status }) => ({
        label: (
          <div className="flex items-center gap-2">
            <VersionName name={methodVersionName({ status, versionLabel })} />
            <MakeMethodVersionStatus status={status} />
          </div>
        ),
        value: id
      }))
    );

    if (availableVersions.length === 1) {
      setSelectedMakeMethod(availableVersions[0].id);
    }
  };

  // Source-method versions for the Get Method modal's item tab. Separate from
  // `makeMethods` above: Save Method lists Draft versions only (the writable
  // ones), while Get Method can read ANY version of the source item's method.
  const [sourceMakeMethods, setSourceMakeMethods] = useState<
    { label: JSX.Element; value: string }[]
  >([]);
  const [selectedSourceVersion, setSelectedSourceVersion] = useState<
    string | null
  >(null);

  const sourceVersionRequestRef = useRef(0);
  const getSourceMakeMethods = async (itemId: string | null) => {
    const requestId = ++sourceVersionRequestRef.current;
    setSourceMakeMethods([]);
    setSelectedSourceVersion(null);
    if (!itemId || !carbon) return;

    const [versions, activeVersion] = await Promise.all([
      carbon
        .from("makeMethod")
        .select("id, version, versionLabel, status")
        .eq("itemId", itemId)
        .eq("companyId", companyId)
        .order("version", { ascending: false }),
      // The default mirrors what get-method uses when no version is chosen:
      // the Active version, else the highest non-archived (which can be a
      // Draft). The view owns that ranking — don't re-derive it here.
      carbon
        .from("activeMakeMethods")
        .select("id")
        .eq("itemId", itemId)
        .eq("companyId", companyId)
        .maybeSingle()
    ]);

    // A newer selection superseded this load — drop it, or a slow item A's
    // versions could render (and submit a versionId) against item B's sourceId.
    if (requestId !== sourceVersionRequestRef.current) return;

    if (versions.error) {
      toast.error(versions.error.message);
      return;
    }

    setSourceMakeMethods(
      (versions.data ?? []).map(({ id, versionLabel, status }) => ({
        label: (
          <div className="flex items-center gap-2">
            <VersionName name={methodVersionName({ status, versionLabel })} />
            <MakeMethodVersionStatus status={status} />
          </div>
        ),
        value: id
      }))
    );

    if (activeVersion.data?.id) {
      setSelectedSourceVersion(activeVersion.data.id);
    }
  };

  useMount(() => {
    if (isJobMethod && routeData?.job.itemId) {
      getMakeMethods(routeData.job.itemId);
    }
  });

  const canUseTools =
    permissions.has(Permissions.Production.Jobs.Edit) &&
    (isJobMethod || isJobMakeMethod);
  const hasPrintLabel = Boolean(
    makeMethod &&
    (makeMethod.requiresSerialTracking || makeMethod.requiresBatchTracking)
  );
  const openGetMethod = () => {
    // The modal's Item picker opens empty — clear any versions loaded on a
    // previous open so the two can't disagree.
    setSourceMakeMethods([]);
    setSelectedSourceVersion(null);
    getMethodModal.onOpen();
  };
  const openConfigure = () => {
    setSelectedConfigureItemId(routeData?.job?.itemId ?? null);
    configureSelectModal.onOpen();
  };
  const canConfigure = configurableItemIds.length > 0 && isJobMethod;

  return (
    <Fragment key={jobId}>
      {canUseTools && (
        <Menubar className={cn(!hasPrintLabel && "max-md:hidden")}>
          <HStack className="w-full justify-start">
            <HStack spacing={0}>
              {/* A rework job has no make method to get: its units come
                  from stock and its routing from a correction. */}
              {!routeData?.job?.reworkFromStock && (
                <RecordAction slot="overflow">
                  <MenubarItem
                    className="rounded-md"
                    isLoading={isGetMethodLoading}
                    isDisabled={isDisabled || isGetMethodLoading}
                    leftIcon={<LuGitBranch />}
                    onClick={openGetMethod}
                  >
                    <Trans>Get Method</Trans>
                  </MenubarItem>
                </RecordAction>
              )}
              <RecordAction slot="overflow">
                <MenubarItem
                  className="rounded-md"
                  isDisabled={
                    !permissions.has(Permissions.Parts.Parts.Edit) ||
                    isSaveMethodLoading
                  }
                  isLoading={isSaveMethodLoading}
                  leftIcon={<LuGitMerge />}
                  onClick={saveMethodModal.onOpen}
                >
                  <Trans>Save Method</Trans>
                </MenubarItem>
              </RecordAction>

              {canConfigure && (
                <RecordAction slot="overflow">
                  <MenubarItem
                    className="rounded-md"
                    leftIcon={<LuSettings />}
                    isDisabled={
                      isDisabled ||
                      !permissions.has(Permissions.Production.Jobs.Edit) ||
                      isConfigureLoading
                    }
                    isLoading={isConfigureLoading}
                    onClick={openConfigure}
                  >
                    <Trans>Configure</Trans>
                  </MenubarItem>
                </RecordAction>
              )}
              {itemLink && (
                <RecordAction slot="overflow">
                  <MenubarItem
                    className="rounded-md"
                    leftIcon={<LuGitFork />}
                    asChild
                  >
                    <PrefetchLink to={itemLink}>
                      <Trans>Item Master</Trans>
                    </PrefetchLink>
                  </MenubarItem>
                </RecordAction>
              )}
              {hasPrintLabel && makeMethod && (
                <PrintButton
                  sourceDocument="Operation"
                  sourceDocumentId={makeMethod.id}
                  locationId={routeData?.job?.locationId ?? undefined}
                  context="workCenter"
                  variant="ghost"
                  fileRoutes={{
                    pdf: path.to.file.operationLabelsPdf,
                    zpl: path.to.file.operationLabelsZpl
                  }}
                />
              )}
            </HStack>
          </HStack>
        </Menubar>
      )}
      <Modal
        open={getMethodModal.isOpen}
        onOpenChange={(open) => {
          if (!open) {
            getMethodModal.onClose();
          }
        }}
      >
        <ModalContent>
          <ValidatedForm
            method="post"
            fetcher={fetcher}
            action={path.to.jobMethodGet}
            validator={getJobMethodValidator}
            onSubmit={getMethodModal.onClose}
          >
            <ModalHeader>
              <ModalTitle>
                <Trans>Get Method</Trans>
              </ModalTitle>
              <ModalDescription>
                Overwrite the job method with the source method
              </ModalDescription>
            </ModalHeader>
            <ModalBody>
              <Tabs defaultValue="item" className="w-full">
                {isJobMethod && (
                  <TabsList className="grid w-full grid-cols-3 mb-4">
                    <TabsTrigger value="item">
                      <LuBlocks className="mr-2" /> Item
                    </TabsTrigger>
                    <TabsTrigger value="quote">
                      <RiProgress4Line className="mr-2" />
                      <Trans>Quote</Trans>
                    </TabsTrigger>
                    <TabsTrigger value="job">
                      <LuCirclePlay className="mr-2" />
                      <Trans>Job</Trans>
                    </TabsTrigger>
                  </TabsList>
                )}
                <TabsContent value="item">
                  {isJobMethod ? (
                    <>
                      <Hidden name="type" value="item" />
                      <Hidden name="targetId" value={jobId} />
                    </>
                  ) : (
                    <>
                      <Hidden name="type" value="method" />
                      <Hidden name="targetId" value={methodId!} />
                    </>
                  )}

                  <VStack spacing={4}>
                    {hasMethods && (
                      <Alert variant="destructive">
                        <LuTriangleAlert className="h-4 w-4" />
                        <AlertTitle>
                          <Trans>
                            This will overwrite the existing job method
                          </Trans>
                        </AlertTitle>
                      </Alert>
                    )}
                    <Item
                      name="sourceId"
                      label={t`Source Method`}
                      termId="method"
                      type={(routeData?.job.itemType ?? "Part") as "Part"}
                      blacklist={configurableItemIds}
                      includeInactive={includeInactive === true}
                      locationId={routeData?.job?.locationId ?? undefined}
                      replenishmentSystem="Make"
                      onChange={(value) => {
                        getSourceMakeMethods(value?.value ?? null);
                      }}
                    />
                    <SelectControlled
                      name="versionId"
                      options={sourceMakeMethods}
                      label={t`Version`}
                      value={selectedSourceVersion ?? undefined}
                      onChange={(value) => {
                        if (value) {
                          setSelectedSourceVersion(value?.value);
                        } else {
                          setSelectedSourceVersion(null);
                        }
                      }}
                      placeholder={
                        sourceMakeMethods.length === 0
                          ? t`No versions available`
                          : undefined
                      }
                    />
                    <div className="flex items-center space-x-2">
                      <Checkbox
                        id="include-inactive"
                        checked={includeInactive}
                        onCheckedChange={setIncludeInactive}
                      />
                      <label
                        htmlFor="include-inactive"
                        className="text-sm font-medium leading-none peer-disabled:cursor-not-allowed peer-disabled:opacity-70"
                      >
                        <Trans>Include Inactive</Trans>
                      </label>
                    </div>

                    <AdvancedSection onChange={setHasMethodParts} />
                  </VStack>
                </TabsContent>
                <TabsContent value="quote">
                  <Hidden name="type" value="quoteLine" />
                  <Hidden name="targetId" value={jobId} />
                  <VStack spacing={4}>
                    <QuoteLineMethodForm />
                    <AdvancedSection onChange={setHasMethodParts} />
                  </VStack>
                </TabsContent>
                <TabsContent value="job">
                  <Hidden name="type" value="job" />
                  <Hidden name="targetId" value={jobId} />
                  <VStack spacing={4}>
                    <CompletedJobMethodForm currentJobId={jobId} />
                    <AdvancedSection onChange={setHasMethodParts} />
                  </VStack>
                </TabsContent>
              </Tabs>
            </ModalBody>
            <ModalFooter>
              <Button onClick={getMethodModal.onClose} variant="secondary">
                <Trans>Cancel</Trans>
              </Button>
              <Submit
                isDisabled={!hasMethodParts}
                variant={hasMethods ? "destructive" : "primary"}
              >
                <Trans>Confirm</Trans>
              </Submit>
            </ModalFooter>
          </ValidatedForm>
        </ModalContent>
      </Modal>
      <Modal
        open={saveMethodModal.isOpen}
        onOpenChange={(open) => {
          if (!open) {
            saveMethodModal.onClose();
          }
        }}
      >
        <ModalContent>
          <ValidatedForm
            method="post"
            fetcher={fetcher}
            action={path.to.jobMethodSave}
            validator={getJobMethodValidator}
            defaultValues={{
              // @ts-expect-error
              itemId: isJobMethod
                ? (routeData?.job?.itemId ?? undefined)
                : undefined
            }}
            onSubmit={saveMethodModal.onClose}
          >
            <ModalHeader>
              <ModalTitle>
                <Trans>Save Method</Trans>
              </ModalTitle>
              <ModalDescription>
                Overwrite the target manufacturing method with the job method
              </ModalDescription>
            </ModalHeader>
            <ModalBody>
              {isJobMethod ? (
                <>
                  <Hidden name="type" value="job" />
                  <Hidden name="sourceId" value={jobId} />
                </>
              ) : (
                <>
                  <Hidden name="type" value="method" />
                  <Hidden name="sourceId" value={methodId!} />
                </>
              )}

              <VStack spacing={4}>
                <Alert variant="destructive">
                  <LuTriangleAlert className="h-4 w-4" />
                  <AlertTitle>
                    <Trans>
                      This will overwrite the target manufacturing method. Each
                      subassembly is saved to a Draft version of its item.
                    </Trans>
                  </AlertTitle>
                </Alert>
                <Item
                  name="itemId"
                  label={t`Target Method`}
                  termId="method"
                  type={(routeData?.job?.itemType ?? "Part") as "Part"}
                  blacklist={configurableItemIds}
                  locationId={routeData?.job?.locationId ?? undefined}
                  onChange={(value) => {
                    if (value) {
                      getMakeMethods(value?.value);
                    } else {
                      setMakeMethods([]);
                      setSelectedMakeMethod(null);
                    }
                  }}
                  includeInactive={includeInactive === true}
                  replenishmentSystem="Make"
                />
                <SelectControlled
                  name="targetId"
                  options={makeMethods}
                  label={t`Version`}
                  value={selectedMakeMethod ?? undefined}
                  onChange={(value) => {
                    if (value) {
                      setSelectedMakeMethod(value?.value);
                    } else {
                      setSelectedMakeMethod(null);
                    }
                  }}
                  placeholder={
                    makeMethods.length === 0
                      ? t`No draft versions available`
                      : undefined
                  }
                />
                <div className="flex items-center space-x-2">
                  <Checkbox
                    id="include-inactive"
                    checked={includeInactive}
                    onCheckedChange={setIncludeInactive}
                  />
                  <label
                    htmlFor="include-inactive"
                    className="text-sm font-medium leading-none peer-disabled:cursor-not-allowed peer-disabled:opacity-70"
                  >
                    <Trans>Include Inactive</Trans>
                  </label>
                </div>

                <AdvancedSection onChange={setHasMethodParts} />
              </VStack>
            </ModalBody>
            <ModalFooter>
              <Button onClick={saveMethodModal.onClose} variant="secondary">
                <Trans>Cancel</Trans>
              </Button>
              <Submit
                variant={hasMethods ? "destructive" : "primary"}
                isDisabled={
                  !selectedMakeMethod ||
                  !permissions.has(Permissions.Parts.Parts.Edit) ||
                  !hasMethodParts
                }
              >
                <Trans>Confirm</Trans>
              </Submit>
            </ModalFooter>
          </ValidatedForm>
        </ModalContent>
      </Modal>
      <Modal
        open={configureSelectModal.isOpen}
        onOpenChange={(open) => {
          if (!open) {
            configureSelectModal.onClose();
          }
        }}
      >
        <ModalContent>
          <ValidatedForm validator={getJobMethodValidator}>
            <ModalHeader>
              <ModalTitle>
                <Trans>Configure Item</Trans>
              </ModalTitle>
              <ModalDescription>
                <Trans>Select an item to configure</Trans>
              </ModalDescription>
            </ModalHeader>
            <ModalBody>
              <Item
                name="sourceId"
                label={t`Item`}
                value={selectedConfigureItemId ?? undefined}
                type={(routeData?.job?.itemType ?? "Part") as "Part"}
                includeInactive={includeInactive === true}
                whitelist={configurableItemIds}
                locationId={routeData?.job?.locationId ?? undefined}
                replenishmentSystem="Make"
                onChange={(value) => {
                  setSelectedConfigureItemId(value?.value ?? null);
                }}
              />
            </ModalBody>
            <ModalFooter>
              <Button
                onClick={configureSelectModal.onClose}
                variant="secondary"
              >
                <Trans>Cancel</Trans>
              </Button>
              <Button
                isDisabled={!selectedConfigureItemId}
                onClick={() =>
                  handleConfigureItemSelect(selectedConfigureItemId)
                }
              >
                <Trans>Next</Trans>
              </Button>
            </ModalFooter>
          </ValidatedForm>
        </ModalContent>
      </Modal>
      <ConfiguratorModal
        open={configuratorModal.isOpen}
        destructive
        initialValues={
          routeData?.job?.configuration
            ? (routeData.job.configuration as Record<string, any>)
            : {}
        }
        groups={configurationParameters.groups}
        parameters={configurationParameters.parameters}
        onClose={() => {
          configuratorModal.onClose();
          setSelectedConfigureItemId(null);
        }}
        onSubmit={(config: Record<string, any>) => {
          saveConfiguration(config);
        }}
      />
    </Fragment>
  );
};

function CompletedJobMethodForm({ currentJobId }: { currentJobId: string }) {
  const { t } = useLingui();
  const jobsFetcher = useLoaderQuery<{
    data: { id: string; jobId: string }[] | null;
  }>(`${path.to.api.jobs}?status=Completed&status=Closed`);

  const jobOptions = useMemo(
    () =>
      jobsFetcher.data?.data
        ?.filter((job) => job.id !== currentJobId)
        .map((job) => ({
          label: job.jobId,
          value: job.id
        })) ?? [],
    [jobsFetcher.data, currentJobId]
  );

  return (
    <Combobox
      name="sourceId"
      label={t`Source Job`}
      options={jobOptions}
      placeholder={t`Select a completed job`}
    />
  );
}

function AdvancedSection({
  onChange
}: {
  onChange?: (hasSelection: boolean) => void;
}) {
  const { t } = useLingui();
  const [open, setOpen] = useState(false);
  const [billOfMaterial, setBillOfMaterial] = useState(true);
  const [billOfProcess, setBillOfProcess] = useState(true);
  const [parameters, setParameters] = useState(true);
  const [tools, setTools] = useState(true);
  const [steps, setSteps] = useState(true);
  const [workInstructions, setWorkInstructions] = useState(true);

  const hasSelection =
    billOfMaterial ||
    (billOfProcess && (parameters || tools || steps || workInstructions));

  useEffect(() => {
    onChange?.(hasSelection);
  }, [hasSelection, onChange]);

  const processChildren = [
    {
      name: "parameters",
      label: t`Parameters`,
      checked: parameters,
      onChange: setParameters
    },
    { name: "tools", label: t`Tools`, checked: tools, onChange: setTools },
    { name: "steps", label: t`Steps`, checked: steps, onChange: setSteps },
    {
      name: "workInstructions",
      label: t`Work Instructions`,
      checked: workInstructions,
      onChange: setWorkInstructions
    }
  ];

  return (
    <Collapsible className="w-full" open={open} onOpenChange={setOpen}>
      <CollapsibleTrigger asChild>
        <Button variant="ghost" className="w-full justify-start gap-2 px-0">
          <LuChevronRight
            className={cn("h-4 w-4 transition-transform", open && "rotate-90")}
          />
          <Trans>Advanced</Trans>
        </Button>
      </CollapsibleTrigger>
      <CollapsibleContent forceMount className={cn(!open && "hidden")}>
        <VStack spacing={2} className="pt-2">
          <div className="flex items-center space-x-2">
            <Checkbox
              id="billOfMaterial"
              name="billOfMaterial"
              checked={billOfMaterial}
              onCheckedChange={(checked) => setBillOfMaterial(!!checked)}
            />
            <label
              htmlFor="billOfMaterial"
              className="text-sm font-medium leading-none"
            >
              <Trans>Bill of Material</Trans>
            </label>
          </div>
          <div className="flex items-center space-x-2">
            <Checkbox
              id="billOfProcess"
              name="billOfProcess"
              checked={billOfProcess}
              onCheckedChange={(checked) => setBillOfProcess(!!checked)}
            />
            <label
              htmlFor="billOfProcess"
              className="text-sm font-medium leading-none"
            >
              <Trans>Bill of Process</Trans>
            </label>
          </div>
          <VStack spacing={2} className="pl-6">
            {processChildren.map(({ name, label, checked, onChange }) => (
              <div key={name} className="flex items-center space-x-2">
                <Checkbox
                  id={name}
                  name={name}
                  disabled={!billOfProcess}
                  checked={billOfProcess ? checked : false}
                  onCheckedChange={(val) => onChange(!!val)}
                />
                <label
                  htmlFor={name}
                  className={cn(
                    "text-sm font-medium leading-none",
                    !billOfProcess && "text-muted-foreground"
                  )}
                >
                  {label}
                </label>
              </div>
            ))}
          </VStack>
        </VStack>
      </CollapsibleContent>
    </Collapsible>
  );
}

export default JobMakeMethodTools;

// A version's name (`v1.1.0`). A Draft's next label is not read here, so a
// Draft shows its status alone.
function VersionName({ name }: { name: string | null }) {
  if (!name) return null;
  return <Badge variant="outline">{name}</Badge>;
}

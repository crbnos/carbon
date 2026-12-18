// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { docUrl } from "@carbon/content/links";
import type { getScimConnection } from "@carbon/ee/scim.server";
import { ValidatedForm } from "@carbon/form";
import { useAction } from "@carbon/query";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
  Heading,
  HStack,
  IconButton,
  Modal,
  ModalBody,
  ModalContent,
  ModalFooter,
  ModalHeader,
  ModalOverlay,
  ModalTitle,
  Select as PlainSelect,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  VStack
} from "@carbon/react";
import { Trans, useLingui } from "@lingui/react/macro";
import { type ReactNode, useState } from "react";
import {
  LuArrowDown,
  LuArrowUp,
  LuTriangleAlert,
  LuUsers
} from "react-icons/lu";
import { type FetcherWithComponents, useFetcher } from "react-router";
import { DateTime } from "~/components";
import { Hidden, Location, Select, Submit } from "~/components/Form";
import { ConfirmDelete } from "~/components/Modals";
import { UpgradeOverlaySection } from "~/components/UpgradeOverlay";
import { usePlanGate } from "~/hooks/usePlanGate";
import {
  SCIM_NOT_MAPPED,
  scimConnectionValidator
} from "~/modules/settings/settings.models";
import { path } from "~/utils/path";
import { CopyableField, StatusDot } from "./SecurityFields";

/** What `getScimConnection` reads for the settings card. */
export type ScimProvisioningData = NonNullable<
  Awaited<ReturnType<typeof getScimConnection>>["data"]
>;

type ScimProvisioningProps = {
  scim: ScimProvisioningData | null;
  baseUrl: string;
  /** `hasNoPermissions`: the type grants nothing in this company. */
  employeeTypes: { id: string; name: string; hasNoPermissions: boolean }[];
  canEdit: boolean;
};

type TokenResponse = { token: string | null };

type EmployeeTypeOptions = {
  employeeTypeOptions: { value: string; label: string }[];
  typesWithoutPermissions: Set<string>;
};

export default function ScimProvisioning({
  scim,
  baseUrl,
  employeeTypes,
  canEdit
}: ScimProvisioningProps) {
  const { t } = useLingui();
  const { isGated } = usePlanGate({ feature: "SCIM" });
  const createFetcher = useFetcher<TokenResponse>();
  const regenerateFetcher = useFetcher<TokenResponse>();
  const [regenerateOpen, setRegenerateOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);

  const connection = scim?.connection ?? null;
  const groups = scim?.groups ?? [];
  const typeOptions: EmployeeTypeOptions = {
    employeeTypeOptions: employeeTypes.map((type) => ({
      value: type.id,
      label: type.name
    })),
    typesWithoutPermissions: new Set(
      employeeTypes
        .filter((type) => type.hasNoPermissions)
        .map((type) => type.id)
    )
  };

  return (
    <>
      <ProvisioningHeader isActive={connection !== null} />

      {connection ? (
        <ConnectionCard
          connection={connection}
          activeCount={scim?.activeCount ?? 0}
          baseUrl={baseUrl}
          canEdit={canEdit}
          isGated={isGated}
          onRegenerate={() => setRegenerateOpen(true)}
          onTurnOff={() => setDeleteOpen(true)}
          {...typeOptions}
        />
      ) : (
        <SetupSection
          fetcher={createFetcher}
          canEdit={canEdit}
          isGated={isGated}
          {...typeOptions}
        />
      )}

      {/* Shown once the identity provider has sent a group: a company that
          does not map groups has nothing to do here. */}
      {connection && groups.length > 0 && (
        <GroupMappingsCard
          groups={groups}
          canEdit={canEdit && !isGated}
          {...typeOptions}
        />
      )}

      <TokenModal
        tokens={[regenerateFetcher.data?.token, createFetcher.data?.token]}
        baseUrl={baseUrl}
      />

      <RegenerateTokenModal
        fetcher={regenerateFetcher}
        open={regenerateOpen}
        onClose={() => setRegenerateOpen(false)}
      />

      <ConfirmDelete
        isOpen={deleteOpen}
        action={path.to.scim}
        fields={{ intent: "delete" }}
        name={t`SCIM Provisioning`}
        title={t`Turn off SCIM provisioning`}
        text={t`Your identity provider can no longer add or remove members. Members it provisioned stay as they are, and setting SCIM up again picks up where it left off.`}
        deleteText={t`Turn off`}
        onCancel={() => setDeleteOpen(false)}
        onSubmit={() => setDeleteOpen(false)}
      />
    </>
  );
}

function ProvisioningHeader({ isActive }: { isActive: boolean }) {
  return (
    <div className="flex items-end justify-between gap-4 w-full">
      <div className="flex flex-col gap-1">
        <Heading size="h3">
          <Trans>Provisioning</Trans>
        </Heading>
        <p className="text-sm text-muted-foreground text-pretty max-w-xl">
          <Trans>
            Let your identity provider add, update and remove members with SCIM.
          </Trans>
        </p>
      </div>
      <StatusDot tone={isActive ? "green" : "gray"}>
        {isActive ? <Trans>Active</Trans> : <Trans>Not configured</Trans>}
      </StatusDot>
    </div>
  );
}

/** The setup form, behind the upgrade overlay without the plan. */
function SetupSection({
  fetcher,
  canEdit,
  isGated,
  ...typeOptions
}: EmployeeTypeOptions & {
  fetcher: FetcherWithComponents<TokenResponse>;
  canEdit: boolean;
  isGated: boolean;
}) {
  const card = (
    <SetupCard
      fetcher={fetcher}
      canEdit={canEdit && !isGated}
      {...typeOptions}
    />
  );
  if (!isGated) return card;

  return (
    <UpgradeOverlaySection
      icon={<LuUsers className="size-6 text-muted-foreground" />}
      title={<Trans>SCIM Provisioning</Trans>}
      description={
        <Trans>
          Add and remove members automatically from Okta or Microsoft Entra ID,
          so people your IT team offboards lose access to Carbon.
        </Trans>
      }
    >
      {card}
    </UpgradeOverlaySection>
  );
}

function SetupCard({
  fetcher,
  canEdit,
  employeeTypeOptions,
  typesWithoutPermissions
}: EmployeeTypeOptions & {
  fetcher: FetcherWithComponents<TokenResponse>;
  canEdit: boolean;
}) {
  const { t } = useLingui();
  return (
    <ValidatedForm
      className="w-full"
      validator={scimConnectionValidator}
      method="post"
      action={path.to.scim}
      fetcher={fetcher}
      defaultValues={{
        defaultEmployeeTypeId: "",
        defaultLocationId: ""
      }}
    >
      <Hidden name="intent" value="create" />
      <Card>
        <CardHeader>
          <CardTitle>
            <Trans>Set up SCIM</Trans>
          </CardTitle>
          <CardDescription>
            <Trans>
              Your identity provider creates members with the default employee
              type and location below. Map its groups to employee types after it
              pushes them.
            </Trans>
          </CardDescription>
        </CardHeader>
        <CardContent>
          <VStack spacing={4}>
            <DefaultEmployeeType
              savedTypeId=""
              placeholder={t`Select`}
              employeeTypeOptions={employeeTypeOptions}
              typesWithoutPermissions={typesWithoutPermissions}
            />
            <Location name="defaultLocationId" label={t`Default location`} />
          </VStack>
        </CardContent>
        <CardFooter className="justify-end">
          <Submit isDisabled={!canEdit} withBlocker={false}>
            <Trans>Generate token</Trans>
          </Submit>
        </CardFooter>
      </Card>
    </ValidatedForm>
  );
}

function ConnectionCard({
  connection,
  activeCount,
  baseUrl,
  canEdit,
  isGated,
  onRegenerate,
  onTurnOff,
  employeeTypeOptions,
  typesWithoutPermissions
}: EmployeeTypeOptions & {
  connection: NonNullable<ScimProvisioningData["connection"]>;
  activeCount: number;
  baseUrl: string;
  canEdit: boolean;
  /** Turning off stays open: a downgraded company can stop its IdP. */
  isGated: boolean;
  onRegenerate: () => void;
  onTurnOff: () => void;
}) {
  const { t } = useLingui();
  const fetcher = useFetcher<TokenResponse>();
  return (
    <ValidatedForm
      className="w-full"
      validator={scimConnectionValidator}
      method="post"
      action={path.to.scim}
      fetcher={fetcher}
      defaultValues={{
        defaultEmployeeTypeId: connection.defaultEmployeeTypeId,
        defaultLocationId: connection.defaultLocationId
      }}
    >
      <Hidden name="intent" value="update" />
      <Card>
        <CardHeader>
          <CardTitle>
            <Trans>SCIM Connection</Trans>
          </CardTitle>
          <CardDescription>
            <Trans>
              Your identity provider adds, updates and removes the members it
              manages.
            </Trans>{" "}
            <a
              href={docUrl("docs/reference/scim-provisioning")}
              target="_blank"
              rel="noreferrer"
              className="underline underline-offset-2 hover:text-foreground"
            >
              <Trans>How SCIM works</Trans>
            </a>
          </CardDescription>
        </CardHeader>
        <CardContent>
          <VStack spacing={4}>
            <CopyableField label={t`SCIM base URL`} value={baseUrl} />
            <div className="grid w-full grid-cols-1 gap-4 sm:grid-cols-3">
              <Fact label={t`Token`}>
                <span className="font-mono">
                  scim_•••{connection.tokenPreview}
                </span>
              </Fact>
              <Fact label={t`Provisioned members`}>{activeCount}</Fact>
              <Fact label={t`Last request`}>
                {connection.lastRequestAt ? (
                  <DateTime
                    value={connection.lastRequestAt}
                    variant="relative"
                  />
                ) : (
                  <Trans>Never</Trans>
                )}
              </Fact>
            </div>
            <DefaultEmployeeType
              savedTypeId={connection.defaultEmployeeTypeId}
              helperText={t`Members in no mapped group get this type`}
              employeeTypeOptions={employeeTypeOptions}
              typesWithoutPermissions={typesWithoutPermissions}
            />
            <Location name="defaultLocationId" label={t`Default location`} />
          </VStack>
        </CardContent>
        <CardFooter className="justify-between">
          <Button
            variant="ghost"
            className="text-destructive hover:text-destructive"
            isDisabled={!canEdit}
            onClick={onTurnOff}
          >
            <Trans>Turn off</Trans>
          </Button>
          <HStack spacing={2}>
            <Button
              variant="secondary"
              isDisabled={!canEdit || isGated}
              onClick={onRegenerate}
            >
              <Trans>Regenerate token</Trans>
            </Button>
            <Submit isDisabled={!canEdit || isGated}>
              <Trans>Save changes</Trans>
            </Submit>
          </HStack>
        </CardFooter>
      </Card>
    </ValidatedForm>
  );
}

/** The default type, with a warning before a type that grants nothing is saved. */
function DefaultEmployeeType({
  savedTypeId,
  employeeTypeOptions,
  typesWithoutPermissions,
  ...select
}: EmployeeTypeOptions & {
  savedTypeId: string;
  placeholder?: string;
  helperText?: string;
}) {
  const { t } = useLingui();
  // Keyed by the saved value, so a save starts from the stored type.
  const [pick, setPick] = useState<{ saved: string; picked: string } | null>(
    null
  );
  const typeId = pick?.saved === savedTypeId ? pick.picked : savedTypeId;

  return (
    <>
      <Select
        name="defaultEmployeeTypeId"
        label={t`Default employee type`}
        options={employeeTypeOptions}
        onChange={(option) =>
          setPick({ saved: savedTypeId, picked: option?.value ?? "" })
        }
        {...select}
      />
      {typesWithoutPermissions.has(typeId) && <NoPermissionsAlert />}
    </>
  );
}

function TokenModal({
  tokens,
  baseUrl
}: {
  /** What each fetcher that makes a token last answered. */
  tokens: (string | null | undefined)[];
  baseUrl: string;
}) {
  const { t } = useLingui();
  // The raw token comes back once, from the fetcher that made it. Closing the
  // modal remembers every dismissed token rather than copying one to state:
  // both fetchers keep their data, so a later setup's token must not hide
  // behind an earlier regenerated one.
  const [dismissedTokens, setDismissedTokens] = useState<string[]>([]);
  const dismissed = new Set(dismissedTokens);
  const token =
    tokens.find(
      (candidate): candidate is string =>
        !!candidate && !dismissed.has(candidate)
    ) ?? null;
  const onDone = () => {
    if (token) setDismissedTokens((current) => [...current, token]);
  };
  // The modal stays mounted so it animates closed; keep the token just
  // dismissed on screen while it does, instead of an empty field.
  const displayedToken = token ?? dismissedTokens.at(-1) ?? "";

  return (
    <Modal
      open={token !== null}
      onOpenChange={(open) => {
        if (!open) onDone();
      }}
    >
      <ModalOverlay />
      <ModalContent>
        <ModalHeader>
          <ModalTitle>
            <Trans>Your SCIM token</Trans>
          </ModalTitle>
        </ModalHeader>
        <ModalBody>
          <VStack spacing={4}>
            <p className="text-sm text-muted-foreground">
              <Trans>
                Enter the base URL and this token in your identity provider's
                provisioning settings. This token is shown once.
              </Trans>
            </p>
            <CopyableField label={t`SCIM base URL`} value={baseUrl} />
            <CopyableField label={t`Token`} value={displayedToken} />
          </VStack>
        </ModalBody>
        <ModalFooter>
          <Button onClick={onDone}>
            <Trans>Done</Trans>
          </Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}

/**
 * Not the shared `Confirm`: that posts through its own fetcher, and the raw
 * token must come back to `fetcher` so the token modal can show it.
 */
function RegenerateTokenModal({
  fetcher,
  open,
  onClose
}: {
  fetcher: FetcherWithComponents<TokenResponse>;
  open: boolean;
  onClose: () => void;
}) {
  return (
    <Modal
      open={open}
      onOpenChange={(isOpen) => {
        if (!isOpen) onClose();
      }}
    >
      <ModalOverlay />
      <ModalContent>
        <ModalHeader>
          <ModalTitle>
            <Trans>Regenerate SCIM token</Trans>
          </ModalTitle>
        </ModalHeader>
        <ModalBody>
          <p className="text-sm text-muted-foreground">
            <Trans>
              The current token stops working at once. Provisioning stops until
              you enter the new token in your identity provider.
            </Trans>
          </p>
        </ModalBody>
        <ModalFooter>
          <Button variant="secondary" onClick={onClose}>
            <Trans>Cancel</Trans>
          </Button>
          <fetcher.Form method="post" action={path.to.scim} onSubmit={onClose}>
            <input type="hidden" name="intent" value="regenerate" />
            <Button
              type="submit"
              isLoading={fetcher.state !== "idle"}
              isDisabled={fetcher.state !== "idle"}
            >
              <Trans>Regenerate</Trans>
            </Button>
          </fetcher.Form>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}

function NoPermissionsAlert() {
  return (
    <Alert variant="warning">
      <LuTriangleAlert />
      <AlertTitle>
        <Trans>This employee type has no permissions</Trans>
      </AlertTitle>
      <AlertDescription>
        <Trans>
          Members who get it can sign in but cannot open anything. Give the type
          permissions in Users → Employee Types, or pick another.
        </Trans>
      </AlertDescription>
    </Alert>
  );
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-1">
      <span className="text-xs font-medium text-muted-foreground">{label}</span>
      <span className="text-sm text-foreground">{children}</span>
    </div>
  );
}

type ScimGroup = ScimProvisioningData["groups"][number];

function GroupMappingsCard({
  groups,
  employeeTypeOptions,
  typesWithoutPermissions,
  canEdit
}: {
  /** In the order they win (the loader sorts them). */
  groups: ScimGroup[];
  employeeTypeOptions: { value: string; label: string }[];
  typesWithoutPermissions: Set<string>;
  canEdit: boolean;
}) {
  // Only the unsaved edits live in state; the groups come from the loader.
  const [types, setTypes] = useState<Record<string, string | null>>({});
  const [order, setOrder] = useState<string[] | null>(null);
  const discard = () => {
    setTypes({});
    setOrder(null);
  };
  const saveFetcher = useAction<{ success?: boolean }>({
    onSuccess: discard,
    onError: () => {
      // The action's flash already says what failed; keep the edits to retry.
    }
  });

  const typeOf = (group: ScimGroup) =>
    group.id in types ? (types[group.id] ?? null) : group.employeeTypeId;
  const byId = new Map(groups.map((group) => [group.id, group]));
  const savedOrder = groups
    .filter((group) => group.employeeTypeId !== null)
    .map((group) => group.id);
  const baseOrder = order ?? savedOrder;
  const ordered = new Set(baseOrder);
  // Mapped groups in the order they win; a newly mapped group goes last.
  const mapped = [
    ...baseOrder.flatMap((id) => {
      const group = byId.get(id);
      return group && typeOf(group) !== null ? [group] : [];
    }),
    ...groups.filter(
      (group) => typeOf(group) !== null && !ordered.has(group.id)
    )
  ];
  // Unmapped groups by name: their place in the order means nothing.
  const unmapped = groups
    .filter((group) => typeOf(group) === null)
    .sort((a, b) => a.displayName.localeCompare(b.displayName));

  const isDirty =
    groups.some((group) => typeOf(group) !== group.employeeTypeId) ||
    mapped.map((group) => group.id).join() !== savedOrder.join();
  const isSaving = saveFetcher.isPending;

  const move = (position: number, direction: "up" | "down") => {
    const next = mapped.map((group) => group.id);
    const target = direction === "up" ? position - 1 : position + 1;
    const moving = next[position];
    const other = next[target];
    if (!moving || !other) return;
    next[position] = other;
    next[target] = moving;
    setOrder(next);
  };

  const save = () =>
    saveFetcher.submit(
      {
        intent: "saveGroupMappings",
        groups: JSON.stringify(
          [...mapped, ...unmapped].map((group) => ({
            groupId: group.id,
            employeeTypeId: typeOf(group)
          }))
        )
      },
      { method: "post", action: path.to.scim }
    );

  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <Trans>Group Mappings</Trans>
        </CardTitle>
        <CardDescription>
          <Trans>
            Choose the employee type each group gives its members. If someone is
            in more than one group, the higher one wins.
          </Trans>
        </CardDescription>
      </CardHeader>
      <CardContent>
        <div className="flex w-full flex-col divide-y divide-border">
          {[...mapped, ...unmapped].map((group, index) => (
            <GroupMappingRow
              key={group.id}
              group={group}
              value={typeOf(group) ?? SCIM_NOT_MAPPED}
              onChange={(value) =>
                setTypes((current) => ({
                  ...current,
                  [group.id]: value === SCIM_NOT_MAPPED ? null : value
                }))
              }
              position={index < mapped.length ? index : null}
              mappedCount={mapped.length}
              onMove={move}
              employeeTypeOptions={employeeTypeOptions}
              hasNoPermissions={typesWithoutPermissions.has(
                typeOf(group) ?? ""
              )}
              isDisabled={!canEdit || isSaving}
            />
          ))}
        </div>
      </CardContent>
      <CardFooter className="justify-end">
        <HStack spacing={2}>
          <Button
            variant="secondary"
            isDisabled={!isDirty || isSaving}
            onClick={discard}
          >
            <Trans>Cancel</Trans>
          </Button>
          <Button
            isDisabled={!canEdit || !isDirty || isSaving}
            isLoading={isSaving}
            onClick={save}
          >
            <Trans>Save changes</Trans>
          </Button>
        </HStack>
      </CardFooter>
    </Card>
  );
}

function GroupMappingRow({
  group,
  value,
  onChange,
  position,
  mappedCount,
  onMove,
  employeeTypeOptions,
  hasNoPermissions,
  isDisabled
}: {
  group: ScimGroup;
  value: string;
  onChange: (value: string) => void;
  /** The group's place among the mapped groups; null when it is unmapped. */
  position: number | null;
  mappedCount: number;
  onMove: (position: number, direction: "up" | "down") => void;
  employeeTypeOptions: { value: string; label: string }[];
  /** The chosen type grants nothing in this company. */
  hasNoPermissions: boolean;
  isDisabled: boolean;
}) {
  const { t } = useLingui();

  return (
    <div className="flex w-full flex-col gap-2 py-3 first:pt-0 last:pb-0 sm:flex-row sm:items-center sm:justify-between">
      <div className="flex min-w-0 flex-col">
        <span className="truncate text-sm font-medium">
          {group.displayName}
        </span>
        <span className="text-xs text-muted-foreground">
          {group.memberCount === 1 ? (
            <Trans>1 member</Trans>
          ) : (
            <Trans>{group.memberCount} members</Trans>
          )}
        </span>
        {hasNoPermissions && (
          <span className="flex items-center gap-1 text-xs text-amber-600 dark:text-amber-500">
            <LuTriangleAlert className="size-3 shrink-0" />
            <Trans>This employee type has no permissions</Trans>
          </span>
        )}
      </div>
      <HStack spacing={1}>
        {position !== null && mappedCount > 1 && (
          <>
            <IconButton
              aria-label={t`Move up`}
              icon={<LuArrowUp />}
              variant="ghost"
              size="sm"
              isDisabled={isDisabled || position === 0}
              onClick={() => onMove(position, "up")}
            />
            <IconButton
              aria-label={t`Move down`}
              icon={<LuArrowDown />}
              variant="ghost"
              size="sm"
              isDisabled={isDisabled || position === mappedCount - 1}
              onClick={() => onMove(position, "down")}
            />
          </>
        )}
        <PlainSelect
          value={value}
          disabled={isDisabled}
          onValueChange={onChange}
        >
          <SelectTrigger
            className="w-full sm:w-56"
            aria-label={t`Employee type for ${group.displayName}`}
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={SCIM_NOT_MAPPED}>
              <Trans>Not mapped</Trans>
            </SelectItem>
            {employeeTypeOptions.map((option) => (
              <SelectItem key={option.value} value={option.value}>
                {option.label}
              </SelectItem>
            ))}
          </SelectContent>
        </PlainSelect>
      </HStack>
    </div>
  );
}

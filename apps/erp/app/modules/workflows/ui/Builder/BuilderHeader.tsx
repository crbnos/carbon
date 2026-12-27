// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Permissions } from "@carbon/database/access";
import type { WorkflowIssue } from "@carbon/ee/workflows";
import {
  Button,
  Modal,
  ModalBody,
  ModalContent,
  ModalFooter,
  ModalHeader,
  ModalOverlay,
  ModalTitle,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
  useDisclosure,
  useViewport,
  EditIcon
} from "@carbon/react";
import { Trans, useLingui } from "@lingui/react/macro";
import { useEffect, useRef, useState } from "react";
import { LuLock } from "react-icons/lu";
import { useFetcher } from "react-router";
import { VersionMenu } from "~/components";
import {
  RecordAction,
  RecordHero,
  RecordPhoneChrome
} from "~/components/Layout/RecordHeader";
import { usePermissions } from "~/hooks";
import { ConfirmUnpublishWorkflow } from "~/modules/workflows/ui/ConfirmUnpublishWorkflow";
import type {
  WorkflowDetail,
  WorkflowVersionSummary
} from "~/modules/workflows/workflows.service";
import { path } from "~/utils/path";
import { useBuilderStore, useBuilderStoreApi } from "./context";
import { WorkflowVersionStatus } from "./WorkflowVersionStatus";

type BuilderHeaderProps = {
  workflow: WorkflowDetail;
  versions: WorkflowVersionSummary[];
  versionId: string;
  onIssues: () => void;
};

function SaveMarker() {
  const saveState = useBuilderStore((state) => state.saveState);
  if (saveState === "idle") return null;

  return (
    <span className="text-[0.6875rem] text-muted-foreground">
      {saveState === "saving" ? (
        <Trans>Saving…</Trans>
      ) : saveState === "saved" ? (
        <Trans>Saved</Trans>
      ) : (
        <Trans>Could not save</Trans>
      )}
    </span>
  );
}

// Renaming is a property of the workflow, not of the version being viewed, so a
// published (read-only) version is still renameable — only the permission gates it.
// `inHero`: the phone hero wraps the title in its own h1 and sets its size.
function WorkflowTitle({
  workflow,
  inHero = false
}: {
  workflow: WorkflowDetail;
  inHero?: boolean;
}) {
  const { t } = useLingui();
  const permissions = usePermissions();
  const fetcher = useFetcher<{ success: boolean }>();
  const [isEditing, setIsEditing] = useState(false);
  // Prevents onBlur from re-submitting after Enter or Escape already resolved
  const settled = useRef(false);

  // Show the in-flight name so the title never flickers back before revalidation.
  const pending = fetcher.formData?.get("name");
  const name = typeof pending === "string" && pending ? pending : workflow.name;
  const Heading = inHero ? "span" : "h1";
  const headingClassName = inHero
    ? "truncate"
    : "truncate text-sm font-semibold";

  function commit(raw: string) {
    if (settled.current) return;
    settled.current = true;
    setIsEditing(false);

    const next = raw.trim();
    if (!next || next === workflow.name) return;

    const formData = new FormData();
    formData.set("id", workflow.id);
    formData.set("name", next);
    formData.set("description", workflow.description ?? "");
    formData.set("type", "inline");
    fetcher.submit(formData, {
      method: "post",
      action: path.to.workflowRename(workflow.id)
    });
  }

  if (!permissions.has(Permissions.Workflows.Workflows.Edit)) {
    return <Heading className={headingClassName}>{name}</Heading>;
  }

  if (isEditing) {
    return (
      <input
        autoFocus
        aria-label={t`Workflow name`}
        className={
          inHero
            ? "w-full bg-transparent font-semibold focus:outline-none"
            : "w-64 max-w-full bg-transparent text-sm font-semibold focus:outline-none"
        }
        defaultValue={name}
        onFocus={(e) => e.currentTarget.select()}
        onBlur={(e) => commit(e.currentTarget.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            commit(e.currentTarget.value);
          } else if (e.key === "Escape") {
            e.preventDefault();
            settled.current = true;
            setIsEditing(false);
          }
        }}
      />
    );
  }

  return (
    <button
      type="button"
      className="group/title flex min-w-0 items-center gap-1.5 text-left"
      title={t`Click to rename`}
      onClick={() => {
        settled.current = false;
        setIsEditing(true);
      }}
    >
      <Heading className={headingClassName}>{name}</Heading>
      <EditIcon className="size-3 shrink-0 text-muted-foreground md:opacity-0 transition-opacity group-hover/title:opacity-100 group-focus-within/title:opacity-100 focus-visible:opacity-100 max-md:size-4" />
    </button>
  );
}

export function BuilderHeader({
  workflow,
  versions,
  versionId,
  onIssues
}: BuilderHeaderProps) {
  const { t } = useLingui();
  const permissions = usePermissions();
  const store = useBuilderStoreApi();
  // The lock glyph means "this is the published version"; the tooltip below distinguishes
  // that from simply lacking permission.
  const isVersionLocked = useBuilderStore((state) => state.isVersionLocked);
  const canEdit = useBuilderStore((state) => state.canEdit);
  const isOwner = useBuilderStore((state) => state.isOwner);
  const isReadOnly = isVersionLocked || !canEdit;
  const { isPhone } = useViewport();

  const publishFetcher = useFetcher<{
    ok?: boolean;
    issues?: WorkflowIssue[];
  }>();
  const versionFetcher = useFetcher();
  const confirmPublish = useDisclosure();
  const confirmUnpublish = useDisclosure();

  const current = versions.find((version) => version.id === versionId);
  const published = versions.find(
    (version) => version.id === workflow.publishedVersionId
  );
  const isPublishedVersion = versionId === workflow.publishedVersionId;

  // Publish issues drive the node outlines and the panel.
  useEffect(() => {
    if (publishFetcher.state !== "idle" || !publishFetcher.data) return;
    const issues = publishFetcher.data.issues ?? [];
    store.getState().setIssues(issues);
    if (issues.length) onIssues();
  }, [publishFetcher.data, publishFetcher.state, store, onIssues]);

  const publish = () => {
    const formData = new FormData();
    formData.set("versionId", versionId);
    publishFetcher.submit(formData, {
      method: "post",
      action: path.to.workflowPublish(workflow.id)
    });
  };

  const lockIndicator = (
    <Tooltip>
      <TooltipTrigger asChild>
        <span className="text-muted-foreground">
          <LuLock className="size-3.5" />
        </span>
      </TooltipTrigger>
      <TooltipContent>
        {isPublishedVersion ? (
          <Trans>
            This version is published. Create a new version to edit.
          </Trans>
        ) : (
          <Trans>You do not have permission to edit workflows</Trans>
        )}
      </TooltipContent>
    </Tooltip>
  );

  return (
    <>
      <RecordHero
        title={<WorkflowTitle workflow={workflow} inHero />}
        status={
          <>
            {isReadOnly && lockIndicator}
            <SaveMarker />
          </>
        }
      />
      <RecordPhoneChrome />
      <header
        // The workflow layout's ground is bg-background — GRAY in the light
        // themes — so a transparent header reads as a gray strip between the
        // palette and canvas, which are card-colored. bg-card is white in light
        // and the standard dark surface in dark, matching the rest of the chrome.
        className="flex h-[var(--topbar-height)] shrink-0 items-center gap-3 border-b bg-card px-4 max-md:hidden"
      >
        {/* One title on phones: its rename input lives in the hero there. */}
        {!isPhone && <WorkflowTitle workflow={workflow} />}

        {isReadOnly && lockIndicator}

        <div className="ml-auto flex items-center gap-2">
          <SaveMarker />
          <RecordAction slot="overflow">
            <VersionMenu
              versions={versions}
              currentVersionId={versionId}
              getKey={(v) => v.id}
              getHref={(v) =>
                `${path.to.workflow(workflow.id)}?version=${v.id}`
              }
              label={
                current && (
                  <span>
                    <Trans>Version {current.versionNumber}</Trans>
                  </span>
                )
              }
              renderLabel={(v) => (
                <span>
                  <Trans>Version {v.versionNumber}</Trans>
                </span>
              )}
              renderStatus={(v) => (
                <WorkflowVersionStatus
                  isPublished={v.id === workflow.publishedVersionId}
                />
              )}
              onNewVersion={
                permissions.has(Permissions.Workflows.Workflows.Create)
                  ? () => {
                      const formData = new FormData();
                      formData.set("copyFromVersionId", versionId);
                      versionFetcher.submit(formData, {
                        method: "post",
                        action: path.to.workflowVersionNew(workflow.id)
                      });
                    }
                  : undefined
              }
            />
          </RecordAction>
          {isPublishedVersion ? (
            <RecordAction slot="primary">
              <Button
                variant="secondary"
                isDisabled={
                  !permissions.has(Permissions.Workflows.Workflows.Edit)
                }
                onClick={confirmUnpublish.onOpen}
              >
                <Trans>Unpublish</Trans>
              </Button>
            </RecordAction>
          ) : (
            <RecordAction slot="primary">
              <Button
                isDisabled={
                  !permissions.has(Permissions.Workflows.Workflows.Edit) ||
                  !isOwner ||
                  publishFetcher.state !== "idle"
                }
                isLoading={publishFetcher.state !== "idle"}
                onClick={() => {
                  // Replacing a published version is worth asking about; a first publish is not.
                  if (published) confirmPublish.onOpen();
                  else publish();
                }}
              >
                <Trans>Publish</Trans>
              </Button>
            </RecordAction>
          )}
        </div>

        <ConfirmUnpublishWorkflow
          open={confirmUnpublish.isOpen}
          workflowId={workflow.id}
          name={workflow.name}
          onClose={confirmUnpublish.onClose}
        />

        {/* Hand-rolled rather than `Confirm`: publish posts `versionId` and reads the returned
          issues back off its own fetcher to outline the failing nodes. */}
        {current && published && (
          <Modal
            open={confirmPublish.isOpen}
            onOpenChange={(open) => {
              if (!open) confirmPublish.onClose();
            }}
          >
            <ModalOverlay />
            <ModalContent>
              <ModalHeader>
                <ModalTitle>{t`Publish Version ${current.versionNumber}?`}</ModalTitle>
              </ModalHeader>
              <ModalBody>
                <p className="text-sm text-muted-foreground">
                  {t`Version ${published.versionNumber} is published now and will be replaced.`}
                </p>
              </ModalBody>
              <ModalFooter>
                <Button variant="secondary" onClick={confirmPublish.onClose}>
                  <Trans>Cancel</Trans>
                </Button>
                <Button
                  onClick={() => {
                    confirmPublish.onClose();
                    publish();
                  }}
                >
                  <Trans>Publish</Trans>
                </Button>
              </ModalFooter>
            </ModalContent>
          </Modal>
        )}
      </header>
    </>
  );
}

// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "@carbon/database";
import { useLoaderQuery } from "@carbon/query";
import {
  Alert,
  AlertDescription,
  Button,
  Checkbox,
  FormControl,
  FormLabel,
  Modal,
  ModalBody,
  ModalContent,
  ModalDescription,
  ModalFooter,
  ModalHeader,
  ModalTitle,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  toast,
  VStack
} from "@carbon/react";
import { Trans, useLingui } from "@lingui/react/macro";
import { useId, useState } from "react";
import { LuInfo } from "react-icons/lu";
import type { MethodDocumentJson } from "~/modules/items/items.utils";
import MakeMethodVersionStatus from "~/modules/items/ui/Item/MakeMethodVersionStatus";
import type { loader as itemVersionsLoader } from "~/routes/api+/methods+/item.$itemId.versions";
import { path } from "~/utils/path";
import { ItemSearchButton } from "./ItemSearch";
import {
  useChangeCounts,
  useMethodEditor,
  useMethodEditorStore
} from "./state/hooks";
import { methodSize, totalChanges } from "./state/model";
import { hasWaitingCorrection } from "./state/model";
import { fetchHead } from "./state/reload";
import { methodVersionName } from "./version-name";

type MakeMethodStatus = Database["public"]["Enums"]["makeMethodStatus"];

/**
 * Copy from another item: the user picks an item and one of its versions
 * (its Active one first), and which bills to take. The copy replaces this
 * Draft's rows as unsaved changes, one undo step, reviewed and saved like
 * any edit.
 */
export function CopyFromItemDialog({
  open,
  onClose,
  itemId,
  types
}: {
  open: boolean;
  onClose: () => void;
  /** The item whose method is open: it is not offered as a source. */
  itemId: string;
  /** The item types the source may be. */
  types: readonly string[];
}) {
  return (
    <Modal open={open} onOpenChange={(next) => !next && onClose()}>
      <ModalContent>
        <CopyFromItemBody itemId={itemId} types={types} onClose={onClose} />
      </ModalContent>
    </Modal>
  );
}

function CopyFromItemBody({
  itemId,
  types,
  onClose
}: {
  itemId: string;
  types: readonly string[];
  onClose: () => void;
}) {
  const { t } = useLingui();
  const store = useMethodEditorStore();
  const [sourceItemId, setSourceItemId] = useState<string | null>(null);
  // The user's pick of a version; until then the item's Active one.
  const [pickedVersion, setPickedVersion] = useState<string | null>(null);
  const [billOfMaterial, setBillOfMaterial] = useState(true);
  const [billOfProcess, setBillOfProcess] = useState(true);
  const [copying, setCopying] = useState(false);

  const { versions, list, versionId, source, sourceName } = useCopySource(
    sourceItemId,
    pickedVersion
  );

  const copy = async () => {
    if (!versionId) return;
    // The copy replaces the corrections, and one that waits takes no change.
    if (billOfProcess && hasWaitingCorrection(store.getState().model)) {
      toast.error(
        t`A correction of this method waits for approval. Copy operations once it is decided.`
      );
      return;
    }
    setCopying(true);
    const head = await fetchHead({ type: "make", id: versionId });
    setCopying(false);
    if (!head) {
      toast.error(t`The other item's method could not be read. Try again.`);
      return;
    }
    store.getState().replace(head, { billOfMaterial, billOfProcess });
    onClose();
  };

  return (
    <>
      <ModalHeader>
        <ModalTitle>
          <Trans>Copy from another item</Trans>
        </ModalTitle>
        <ModalDescription>
          <Trans>
            Replace this Draft's method with a copy of another item's version.
          </Trans>
        </ModalDescription>
      </ModalHeader>
      <ModalBody>
        <VStack spacing={4}>
          <ItemSearchButton
            value={sourceItemId}
            label={t`Source item`}
            types={types}
            isDisabled={copying}
            onPick={(item) => {
              if (item.id === itemId) {
                toast.error(t`Choose another item than this one.`);
                return;
              }
              setSourceItemId(item.id);
              setPickedVersion(null);
            }}
          />
          <SourceVersionSelect
            hasItem={sourceItemId !== null}
            isPending={versions.isPending}
            list={list}
            versionId={versionId}
            onPick={setPickedVersion}
          />
          <div className="flex flex-col gap-2">
            <label className="flex items-center gap-2 text-sm">
              <Checkbox
                isChecked={billOfMaterial}
                onCheckedChange={(checked) => setBillOfMaterial(!!checked)}
              />
              <Trans>Bill of material</Trans>
            </label>
            <label className="flex items-center gap-2 text-sm">
              <Checkbox
                isChecked={billOfProcess}
                onCheckedChange={(checked) => setBillOfProcess(!!checked)}
              />
              <Trans>
                Bill of process: operations, steps, tools and corrections
              </Trans>
            </label>
          </div>
          {source.data && (billOfMaterial || billOfProcess) && (
            <CopyEffects
              source={source.data}
              sourceName={sourceName}
              billOfMaterial={billOfMaterial}
              billOfProcess={billOfProcess}
            />
          )}
          {source.error && (
            <p className="text-sm text-destructive">
              <Trans>This version could not be read. Try again.</Trans>
            </p>
          )}
        </VStack>
      </ModalBody>
      <ModalFooter>
        <Button variant="secondary" onClick={onClose} isDisabled={copying}>
          <Trans>Cancel</Trans>
        </Button>
        <Button
          onClick={copy}
          isLoading={copying}
          isDisabled={
            copying || !source.data || (!billOfMaterial && !billOfProcess)
          }
        >
          <Trans>Copy</Trans>
        </Button>
      </ModalFooter>
    </>
  );
}

/**
 * The version the copy reads: the user's pick, else the item's Active one,
 * else its first; with its method and the name the dialog calls it by.
 */
function useCopySource(
  sourceItemId: string | null,
  pickedVersion: string | null
) {
  const versions = useLoaderQuery<typeof itemVersionsLoader>(
    sourceItemId ? path.to.api.methodItemVersions(sourceItemId) : null
  );
  const list = versions.data ?? [];
  const versionId =
    pickedVersion ??
    list.find((v) => v.status === "Active")?.id ??
    list[0]?.id ??
    null;
  const source = useLoaderQuery<MethodDocumentJson>(
    versionId ? path.to.api.methodDocument("make", versionId) : null
  );
  const version = list.find((v) => v.id === versionId);
  const name = version ? methodVersionName(version) : null;
  const sourceName = [source.data?.root.readableId, name]
    .filter(Boolean)
    .join(" ");
  return { versions, list, versionId, source, sourceName };
}

function SourceVersionSelect({
  hasItem,
  isPending,
  list,
  versionId,
  onPick
}: {
  hasItem: boolean;
  isPending: boolean;
  list: ReturnType<typeof useCopySource>["list"];
  versionId: string | null;
  onPick: (versionId: string) => void;
}) {
  const { t } = useLingui();
  const ids = useId();
  return (
    <FormControl isDisabled={!hasItem || list.length === 0}>
      <FormLabel htmlFor={`${ids}-version`}>
        <Trans>Source version</Trans>
      </FormLabel>
      <Select
        value={versionId ?? undefined}
        onValueChange={onPick}
        disabled={!hasItem || list.length === 0}
      >
        <SelectTrigger id={`${ids}-version`}>
          <SelectValue
            placeholder={
              !hasItem
                ? t`Choose an item first`
                : isPending
                  ? t`Loading…`
                  : t`This item has no method`
            }
          />
        </SelectTrigger>
        <SelectContent>
          {list.map((v) => (
            <SelectItem key={v.id} value={v.id}>
              <span className="flex items-center gap-2">
                {methodVersionName(v)}
                <MakeMethodVersionStatus
                  status={v.status as MakeMethodStatus}
                />
              </span>
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </FormControl>
  );
}

/** What the copy replaces in this Draft, in the user's words, before they confirm it. */
function CopyEffects({
  source,
  sourceName,
  billOfMaterial,
  billOfProcess
}: {
  source: MethodDocumentJson;
  sourceName: string;
  billOfMaterial: boolean;
  billOfProcess: boolean;
}) {
  const operations = useMethodEditor((s) => methodSize(s.model).operations);
  const parts = useMethodEditor((s) => methodSize(s.model).parts);
  const counts = useChangeCounts();
  const unsaved = totalChanges(counts) > 0;
  const sourceOperations = source.rows.operation.length;
  const sourceParts = source.rows.material.length;
  const pointsOfUse = source.materialUses.length > 0;
  return (
    <Alert>
      <LuInfo className="h-4 w-4" aria-hidden />
      <AlertDescription className="flex flex-col gap-1">
        {billOfProcess && (
          <span>
            <Trans>
              {operations} operations of this Draft are replaced by{" "}
              {sourceOperations} from {sourceName}.
            </Trans>
          </span>
        )}
        {billOfMaterial && (
          <span>
            <Trans>
              {parts} parts of this Draft are replaced by {sourceParts} from{" "}
              {sourceName}.
            </Trans>
          </span>
        )}
        {billOfProcess && !billOfMaterial && (
          <span>
            <Trans>Parts on replaced operations stay, on no operation.</Trans>
          </span>
        )}
        {pointsOfUse && billOfMaterial && billOfProcess && (
          <span>
            <Trans>
              Points of use of kit parts are not copied: add them after you
              save.
            </Trans>
          </span>
        )}
        {unsaved && (
          <span>
            <Trans>
              Your unsaved changes to the rows it replaces are replaced too.
            </Trans>
          </span>
        )}
        <span>
          <Trans>
            Nothing is saved until you Review and save. Undo takes the copy
            back.
          </Trans>
        </span>
      </AlertDescription>
    </Alert>
  );
}

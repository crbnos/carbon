// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { useCarbon } from "@carbon/auth";
import { getCompanyPrivateBucket, storage } from "@carbon/files";
import { convertHeicToJpeg, isHeic } from "@carbon/files/media";
import { Button, toast } from "@carbon/react";
import { Trans, useLingui } from "@lingui/react/macro";
import { nanoid } from "nanoid";
import {
  type ChangeEvent,
  type ReactNode,
  useMemo,
  useRef,
  useState
} from "react";
import { LuHammer, LuPlus } from "react-icons/lu";
import { useShallow } from "zustand/react/shallow";
import {
  Boolean,
  Input,
  Number as NumberField,
  Select,
  UnitOfMeasure
} from "~/components/Form";
import { InspectionResultSpec } from "~/components/Form/InspectionResultSpec";
import { PhotoCaptures } from "~/components/Form/PhotoCaptures";
import {
  type EditorSlide,
  SlidesEditor,
  uploadStepSlideModel
} from "~/components/SlidesEditor";
import {
  EveryStepToolsNote,
  type StepLinkItem,
  StepLinkEditor
} from "~/components/StepLinkEditor";
import { useUser } from "~/hooks";
import {
  procedureStepType,
  type SlideAnnotation
} from "~/modules/shared/shared.models";
import { useAddRow } from "./AddRowPicker";
import { StepResultMap } from "./InspectorCorrection";
import {
  Field,
  options,
  RichTextField,
  Section,
  TitleField,
  text,
  useRowForm
} from "./InspectorForm";
import {
  useChildren,
  useLabels,
  useMethodEditor,
  useMethodEditorStore,
  useOperationNumber,
  useStepLinks
} from "./state/hooks";
import { groupKey, type RowKey, rowValues } from "./state/model";
import { StepKitUses } from "./StepKitUses";

export function StepFields({ operation }: { operation: RowKey | null }) {
  const { t } = useLingui();
  const { row, set } = useRowForm();
  const type = row.values.type;
  return (
    <>
      <TitleField
        name="name"
        label={t`Step name`}
        placeholder={t`Untitled step`}
      />
      <Section>
        <Field name="type" label={t`Type`}>
          <Select
            name="type"
            label={t`Type`}
            options={options(procedureStepType)}
            onChange={(picked) => set({ type: picked?.value ?? null })}
          />
        </Field>
        <Field name="required" label={t`Required`}>
          <Boolean
            name="required"
            label={t`Required`}
            onChange={(value) => set({ required: value })}
          />
        </Field>
        {type === "Measurement" && (
          <>
            <Field name="unitOfMeasureCode" label={t`Unit`}>
              <UnitOfMeasure
                name="unitOfMeasureCode"
                label={t`Unit`}
                onChange={(picked) =>
                  set({ unitOfMeasureCode: picked?.value ?? null })
                }
              />
            </Field>
            <Field
              name="minValue"
              label={t`Lowest allowed`}
              rule={{ type: "numeric" }}
            >
              <NumberField
                name="minValue"
                label={t`Lowest allowed`}
                onChange={(value) => set({ minValue: value })}
              />
            </Field>
            <Field
              name="maxValue"
              label={t`Highest allowed`}
              rule={{ type: "numeric" }}
            >
              <NumberField
                name="maxValue"
                label={t`Highest allowed`}
                onChange={(value) => set({ maxValue: value })}
              />
            </Field>
          </>
        )}
        {type === "List" && (
          <Field name="listValues" label={t`Options`}>
            <Input
              name="listValues"
              label={t`Options`}
              helperText={t`Separate options with commas`}
              defaultValue={(
                (row.values.listValues as string[] | null) ?? []
              ).join(", ")}
              onBlur={(e) =>
                set({
                  listValues: e.currentTarget.value
                    .split(",")
                    .map((value) => value.trim())
                    .filter((value) => value.length > 0)
                })
              }
            />
          </Field>
        )}
      </Section>

      {type === "Inspection" && <InspectionFields />}

      {(type === "List" || type === "Inspection" || type === "Measurement") && (
        <StepResultMap step={row.key} />
      )}

      <Section title={t`Instruction`} grid={false}>
        <RichTextField
          name="description"
          label={t`Instruction`}
          placeholder={t`What the operator does or checks. Type @ to name a tool or part.`}
        />
      </Section>

      <Section title={t`Slides`} grid={false}>
        <StepSlides />
      </Section>

      {operation && (
        <Section title={t`Tools and parts`} grid={false}>
          <StepLinks operation={operation} />
        </Section>
      )}

      {operation && <StepKitUses operation={operation} />}
    </>
  );
}

/**
 * An Inspection step's photos and results. Each commits as the step's own
 * columns; an undo remounts the form, so both read the row's values again.
 */
function InspectionFields() {
  const { t } = useLingui();
  const companyId = useUser().company.id;
  const { row, set, isDisabled } = useRowForm();
  return (
    <>
      <Section title={t`Photos`} grid={false}>
        <Field name="photoCaptures" label={t`Photos`}>
          <PhotoCaptures
            name="photoCaptures"
            defaultValue={row.values.photoCaptures}
            companyId={companyId}
            isDisabled={isDisabled}
            onChange={(photoCaptures) => set({ photoCaptures })}
          />
        </Field>
      </Section>
      <Section title={t`Results`} grid={false}>
        <Field name="inspectionSpec" label={t`Results`}>
          <InspectionResultSpec
            defaultSpec={row.values.inspectionSpec}
            defaultKey={(row.values.key as string | null) ?? null}
            isDisabled={isDisabled}
            onChange={set}
          />
        </Field>
      </Section>
    </>
  );
}

/**
 * A step's slides. A file goes to storage when it is chosen; the slide row
 * that points at it is a change like any other, saved with the method.
 */
function StepSlides() {
  const { t } = useLingui();
  const { carbon } = useCarbon();
  const companyId = useUser().company.id;
  const { row, isDisabled } = useRowForm();
  const store = useMethodEditorStore();
  const keys = useChildren(row.key, "slide");
  const rows = useMethodEditor(
    useShallow((s) => keys.map((k) => s.model.rows.get(k)!))
  );
  const edits = useMethodEditor(
    useShallow((s) => keys.map((k) => s.model.edits.get(k)))
  );
  const slides = useMemo(
    () =>
      rows.map((slide, i): EditorSlide => {
        const v = rowValues(slide, edits[i]);
        return {
          key: slide.lineageId,
          imagePath: (v.imagePath as string | null) ?? null,
          modelUploadId: (v.modelUploadId as string | null) ?? null,
          caption: (v.caption as string | null) ?? null,
          size: (v.size as EditorSlide["size"]) ?? null,
          annotations: (v.annotations as SlideAnnotation[] | null) ?? null
        };
      }),
    [rows, edits]
  );
  const [busy, setBusy] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const modelInputRef = useRef<HTMLInputElement>(null);

  const add = (file: {
    imagePath: string | null;
    modelUploadId: string | null;
  }) =>
    store.getState().create({
      entity: "slide",
      parent: row.key,
      fields: { ...file, caption: "", size: "medium", annotations: [] }
    });
  const update = (index: number, fields: Record<string, unknown>) => {
    const key = keys[index];
    if (key) store.getState().setFields(key, fields);
  };
  const upload = async (
    e: ChangeEvent<HTMLInputElement>,
    send: (file: File) => Promise<void>
  ) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file || !carbon) return;
    setBusy(true);
    try {
      await send(file);
    } finally {
      setBusy(false);
    }
  };

  return (
    <SlidesEditor
      variant="section"
      slides={slides}
      isDisabled={isDisabled}
      busy={busy}
      fileInputRef={fileInputRef}
      modelInputRef={modelInputRef}
      onFileChange={(e) =>
        upload(e, async (file) => {
          if (!carbon) return;
          const image = isHeic(file.name, file.type)
            ? await convertHeicToJpeg(carbon, {
                bucket: getCompanyPrivateBucket(companyId),
                directory: `${companyId}/tmp`,
                file
              })
            : file;
          const ext = image.name.split(".").pop();
          const result = await storage(carbon)
            .company(companyId)
            .upload(`${companyId}/parts/${nanoid()}.${ext}`, image);
          if (result.error || !result.data) {
            toast.error(t`Failed to upload image`);
            return;
          }
          add({ imagePath: result.data.path, modelUploadId: null });
        })
      }
      onModelFileChange={(e) =>
        upload(e, async (file) => {
          if (!carbon) return;
          const modelUploadId = await uploadStepSlideModel(
            carbon,
            companyId,
            file
          );
          if (!modelUploadId) {
            toast.error(t`Failed to upload model`);
            return;
          }
          add({ imagePath: null, modelUploadId });
        })
      }
      onRemove={(index) => {
        const key = keys[index];
        if (key) store.getState().remove([key]);
      }}
      onCaptionBlur={(index, caption) => update(index, { caption })}
      onAnnotationsChange={(index, annotations) =>
        update(index, { annotations })
      }
    />
  );
}

const itemOf = (key: RowKey) => (key.startsWith("tool:") ? "toolId" : "itemId");

/**
 * The tools and parts of the step's operation that the step uses. Each link
 * is one change and one undo step. A tool linked to no step is used on every
 * step, so the note counts those.
 */
function StepLinks({ operation }: { operation: RowKey }) {
  const { t } = useLingui();
  const { row, isDisabled } = useRowForm();
  const store = useMethodEditorStore();
  const labels = useLabels();
  const links = useStepLinks(row.key);
  const parts = useChildren(operation, "material");
  const tools = useChildren(operation, "tool");
  // [item id, quantity, description] per part, then [item id, quantity] per tool.
  const values = useMethodEditor(
    useShallow((s) =>
      [...parts, ...tools].flatMap((key) => {
        const r = s.model.rows.get(key)!;
        const v = rowValues(r, s.model.edits.get(key));
        return [
          text(v[itemOf(key)]),
          Number(v.quantity ?? 1),
          text(v.description)
        ];
      })
    )
  );
  const everyStep = useMethodEditor((s) => {
    const linked = new Set<RowKey>();
    for (const step of s.model.children.get(groupKey(operation, "step")) ?? [])
      for (const link of s.model.links.get(step) ?? []) linked.add(link.target);
    return tools.filter((tool) => !linked.has(tool)).length;
  });

  const view = useMemo(() => {
    const quantityOf = new Map(links.map((l) => [l.target, l.quantity]));
    const itemAt = (key: RowKey, i: number): StepLinkItem => {
      const itemId = values[i * 3] as string;
      const item = labels.items[itemId];
      const description = values[i * 3 + 2] as string;
      return {
        id: key,
        name: item?.readableIdWithRevision ?? (description || "…"),
        secondary: description || item?.name,
        quantity: values[i * 3 + 1] as number,
        linkedQuantity: quantityOf.get(key) ?? null,
        primary: true
      };
    };
    return {
      parts: parts.map((key, i) => itemAt(key, i)),
      tools: tools.map((key, i) => itemAt(key, parts.length + i)),
      linkedParts: parts.filter((key) => quantityOf.has(key)),
      linkedTools: tools.filter((key) => quantityOf.has(key))
    };
  }, [links, values, labels, parts, tools]);

  const { link, unlink } = store.getState();
  const addRow = useAddRow();
  const op = useOperationNumber(operation);
  // With nothing of the operation's left to link, a new one is made on the
  // operation and linked here, in one go.
  const newPart = !isDisabled && view.parts.length === view.linkedParts.length;
  const newTool = !isDisabled && view.tools.length === view.linkedTools.length;
  return (
    <div className="flex flex-col gap-4">
      <StepLinkEditor
        label={t`Parts`}
        addLabel={t`Add parts`}
        emptyLabel={t`No parts`}
        searchPlaceholder={t`Search parts...`}
        removeLabel={t`Remove part`}
        items={view.parts}
        linkedIds={view.linkedParts}
        isDisabled={isDisabled}
        onAdd={(target) =>
          link(row.key, {
            entity: "materialStep",
            target: target as RowKey,
            quantity: null
          })
        }
        onRemove={(target) =>
          unlink(row.key, { entity: "materialStep", target: target as RowKey })
        }
        onQuantityChange={(target, quantity) =>
          link(row.key, {
            entity: "materialStep",
            target: target as RowKey,
            quantity
          })
        }
      />
      {newPart && (
        <NewLinked
          hint={t`A new part goes on Op ${op} and is used at this step.`}
          onClick={() =>
            addRow({ entity: "material", parent: operation, linkTo: row.key })
          }
        >
          <Trans>Add a new part</Trans>
        </NewLinked>
      )}
      <StepLinkEditor
        label={t`Tools`}
        addLabel={t`Add tools`}
        emptyLabel={t`No tools`}
        searchPlaceholder={t`Search tools...`}
        removeLabel={t`Remove tool`}
        icon={<LuHammer />}
        items={view.tools}
        linkedIds={view.linkedTools}
        isDisabled={isDisabled}
        onAdd={(target) =>
          link(row.key, {
            entity: "toolStep",
            target: target as RowKey,
            quantity: null
          })
        }
        onRemove={(target) =>
          unlink(row.key, { entity: "toolStep", target: target as RowKey })
        }
        note={everyStep > 0 && <EveryStepToolsNote count={everyStep} />}
      />
      {newTool && (
        <NewLinked
          hint={t`A new tool goes on Op ${op} and is used at this step.`}
          onClick={() =>
            addRow({ entity: "tool", parent: operation, linkTo: row.key })
          }
        >
          <Trans>Add a new tool</Trans>
        </NewLinked>
      )}
    </div>
  );
}

/** Makes a tool or part on the step's operation and links it to the step. */
function NewLinked({
  hint,
  onClick,
  children
}: {
  hint: string;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <div className="-mt-2 flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
      <p className="text-xs text-muted-foreground text-pretty">{hint}</p>
      <Button
        variant="secondary"
        size="sm"
        leftIcon={<LuPlus />}
        onClick={onClick}
      >
        {children}
      </Button>
    </div>
  );
}

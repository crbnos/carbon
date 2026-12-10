// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { useCarbon } from "@carbon/auth";
import { storage } from "@carbon/files";
import { getCompanyPrivateBucket } from "@carbon/files";
import { convertHeicToJpeg, isHeic } from "@carbon/files/media";
import { toast } from "@carbon/react";
import { useLingui } from "@lingui/react/macro";
import { nanoid } from "nanoid";
import { useMemo, useRef, useState } from "react";
import {
  type EditorSlide,
  SlidesEditor,
  uploadStepSlideModel
} from "~/components/SlidesEditor";
import { useUser } from "~/hooks";
import type { SlideAnnotation } from "~/modules/shared/shared.models";
import type { MethodChange } from "../../items.models";
import type { MethodRow } from "../../items.utils";
import { markKey } from "./apply-changes";
import { useMethodEditor, useMethodEditorApi } from "./context";

/**
 * A step's slides. A file goes to storage when it is chosen; the slide row
 * that points at it joins the changes and is saved with the method.
 */
export function StepSlides({
  row,
  isDisabled
}: {
  row: MethodRow;
  isDisabled: boolean;
}) {
  const { t } = useLingui();
  const { carbon } = useCarbon();
  const companyId = useUser().company.id;
  const store = useMethodEditorApi();
  const working = useMethodEditor((s) => s.working);
  const [busy, setBusy] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const modelInputRef = useRef<HTMLInputElement>(null);

  const rows = useMemo(
    () =>
      working.doc.rows.slide
        .filter(
          (slide) =>
            slide.stepId === row.id &&
            working.marks.get(markKey("slide", slide.lineageId)) !== "deleted"
        )
        .sort((a, b) => Number(a.sortOrder ?? 0) - Number(b.sortOrder ?? 0)),
    [working, row.id]
  );
  const slides: EditorSlide[] = rows.map((slide) => ({
    key: slide.lineageId,
    imagePath: (slide.imagePath as string | null) ?? null,
    modelUploadId: (slide.modelUploadId as string | null) ?? null,
    caption: (slide.caption as string | null) ?? null,
    size: (slide.size as EditorSlide["size"]) ?? null,
    annotations: (slide.annotations as SlideAnnotation[] | null) ?? null
  }));

  const apply = (change: MethodChange) => store.getState().apply([change]);
  const addSlide = (file: {
    imagePath: string | null;
    modelUploadId: string | null;
  }) => {
    const lineageId = `lin_${nanoid()}`;
    apply({
      op: "create",
      entity: "slide",
      ref: lineageId,
      lineageId,
      parent: { lineageId: row.lineageId },
      fields: { ...file, caption: "", size: "medium", annotations: [] }
    });
  };
  const update = (index: number, fields: Record<string, unknown>) => {
    const slide = rows[index];
    if (slide)
      apply({
        op: "update",
        entity: "slide",
        lineageId: slide.lineageId,
        fields
      });
  };
  const upload = async (
    e: React.ChangeEvent<HTMLInputElement>,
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
          addSlide({ imagePath: result.data.path, modelUploadId: null });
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
          addSlide({ imagePath: null, modelUploadId });
        })
      }
      onRemove={(index) => {
        const slide = rows[index];
        if (slide)
          apply({ op: "delete", entity: "slide", lineageId: slide.lineageId });
      }}
      onCaptionBlur={(index, caption) => {
        if ((rows[index]?.caption ?? "") !== caption)
          update(index, { caption });
      }}
      onAnnotationsChange={(index, annotations) =>
        update(index, { annotations })
      }
    />
  );
}

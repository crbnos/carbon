// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  type DocumentTemplate,
  isFigureProblem
} from "@carbon/documents/template";
import { getLogger } from "@carbon/logger";
import { Spinner, toast } from "@carbon/react";
import { Trans, useLingui } from "@lingui/react/macro";
import { lazy, Suspense, useEffect, useRef, useState } from "react";
import {
  changedNotes,
  changedPartNumberDisplay,
  draftProblems,
  useEditorData,
  useEditorStore,
  usePrintedValues
} from "./context";
import { type PageClick, resolveClick } from "./previewClick";
import { fillPrintedTexts, printedTexts } from "./previewText";

const PreviewPages = lazy(() => import("./PreviewPages"));

const logger = getLogger("erp", "templatepreview");

const PREVIEW_DEBOUNCE_MS = 500;

type Drawn = Pick<DocumentTemplate, "blocks" | "settings">;

/**
 * What the preview shows besides the PDF: `drawing` while the route renders the
 * draft, `paused` while a text changes a figure, `failed` when the last render
 * or draw failed.
 */
type PreviewStatus = "drawing" | "shown" | "paused" | "failed";

/**
 * The draft as the preview route prints it, rendered again once the draft rests.
 * A plain POST, not a fetcher: the route answers with a PDF, and a fetcher's POST
 * would revalidate the page and mark every cached read stale on each change.
 */
function useDraftPdf(previewPath: string) {
  const blocks = useEditorStore((s) => s.blocks);
  const theme = useEditorStore((s) => s.theme);
  const settings = useEditorStore((s) => s.settings);
  const headerSectionId = useEditorStore((s) => s.headerSectionId);
  const footerSectionId = useEditorStore((s) => s.footerSectionId);
  const headerConfig = useEditorStore((s) => s.headerConfig);
  const previewId = useEditorStore((s) => s.previewId);
  const documentType = useEditorStore((s) => s.documentType);
  const document = useEditorStore((s) => s.document);
  const notes = useEditorStore(changedNotes);
  const partNumberDisplay = useEditorStore(changedPartNumberDisplay);
  const previewNonce = useEditorStore((s) => s.previewNonce);
  const labelSizeId = useEditorStore((s) => s.labelSizeId);
  const [url, setUrl] = useState<string | null>(null);
  const [status, setStatus] = useState<PreviewStatus>("drawing");
  // What each PDF was drawn from: the shown one can be older than the draft.
  const drawnFrom = useRef(new Map<string, Drawn>());

  useEffect(() => {
    const controller = new AbortController();
    const handle = setTimeout(async () => {
      // No figure the record does not say reaches a PDF; the field shows why. A
      // locked record prints what it saved, whatever the draft says.
      if (
        !document?.locked &&
        draftProblems({ documentType, document, blocks, settings }).some(
          isFigureProblem
        )
      ) {
        setStatus("paused");
        return;
      }
      setStatus("drawing");
      try {
        const formData = new FormData();
        formData.append("blocks", JSON.stringify(blocks));
        formData.append("theme", JSON.stringify(theme));
        formData.append("settings", JSON.stringify(settings));
        formData.append("headerSectionId", headerSectionId ?? "");
        formData.append("footerSectionId", footerSectionId ?? "");
        formData.append("headerConfig", JSON.stringify(headerConfig));
        formData.append("labelSizeId", labelSizeId);
        if (previewId) formData.append("previewId", previewId);
        if (notes !== undefined) formData.append("notes", notes);
        if (partNumberDisplay !== undefined) {
          formData.append("partNumberDisplay", partNumberDisplay);
        }
        const response = await fetch(previewPath, {
          method: "post",
          body: formData,
          signal: controller.signal
        });
        if (!response.ok) {
          setStatus("failed");
          logger.error("The preview could not be rendered", {
            status: response.status
          });
          return;
        }
        const blob = await response.blob();
        const nextUrl = URL.createObjectURL(blob);
        drawnFrom.current.set(nextUrl, { blocks, settings });
        setUrl(nextUrl);
        setStatus("shown");
      } catch (error) {
        if (!controller.signal.aborted) {
          setStatus("failed");
          logger.error("Failed to render the template preview", { error });
        }
      }
    }, PREVIEW_DEBOUNCE_MS);

    return () => {
      controller.abort();
      clearTimeout(handle);
    };
    // `headerConfig` is a dep so logo/header edits (sent in the payload and
    // applied server-side) retrigger a fresh render without a save round-trip.
  }, [
    blocks,
    theme,
    settings,
    headerSectionId,
    footerSectionId,
    headerConfig,
    previewId,
    previewPath,
    previewNonce,
    labelSizeId,
    documentType,
    document,
    partNumberDisplay,
    notes
  ]);

  useEffect(() => {
    const urls = drawnFrom.current;
    return () => {
      for (const url of urls.keys()) URL.revokeObjectURL(url);
    };
  }, []);

  // The file on screen and the newest stay; any in between never showed. Read the
  // newest from the map: this runs from a draw that started before it arrived.
  const onShown = (shown: string) => {
    setStatus((current) => (current === "failed" ? "shown" : current));
    const newest = [...drawnFrom.current.keys()].at(-1);
    for (const drawn of drawnFrom.current.keys()) {
      if (drawn !== shown && drawn !== newest) {
        URL.revokeObjectURL(drawn);
        drawnFrom.current.delete(drawn);
      }
    }
  };

  // A render in flight brings a new file, drawn on its own.
  const onDrawFailed = () =>
    setStatus((current) => (current === "drawing" ? current : "failed"));

  return { url, status, drawnFrom, onShown, onDrawFailed };
}

/**
 * Server-rendered preview. The PDF is generated by the `.preview` route (Node,
 * where @react-pdf/renderer's Buffer/stream deps exist), so it is
 * byte-identical to the real document route. It is drawn with pdf.js rather
 * than the browser's own viewer because a click on a word must reach the
 * editor: it selects the block that prints the word and points its panel at it.
 */
export function TemplatePreview({ previewPath }: { previewPath: string }) {
  const { t } = useLingui();
  const { sections } = useEditorData();
  const blocks = useEditorStore((s) => s.blocks);
  const settings = useEditorStore((s) => s.settings);
  const headerSectionId = useEditorStore((s) => s.headerSectionId);
  const footerSectionId = useEditorStore((s) => s.footerSectionId);
  const documentType = useEditorStore((s) => s.documentType);
  const document = useEditorStore((s) => s.document);
  const focusText = useEditorStore((s) => s.focusText);
  const pointedAtPage = useEditorStore((s) => s.textFocus?.fromPage === true);
  const documentValues = usePrintedValues();
  const { url, status, drawnFrom, onShown, onDrawFailed } =
    useDraftPdf(previewPath);
  // A locked value is no text the panel can show.
  const textToChange =
    status === "paused"
      ? draftProblems({ documentType, document, blocks, settings }).find(
          (problem) =>
            isFigureProblem(problem) && problem.code !== "valueLocked"
        )
      : undefined;

  const onTextClick = (click: PageClick) => {
    const drawn = drawnFrom.current.get(click.file);
    if (!drawn) return false;
    const words = printedTexts(documentType, drawn.blocks, drawn.settings, {
      content: (id) => sections.find((section) => section.id === id)?.content,
      headerSectionId,
      footerSectionId
    });
    const hit = resolveClick(
      click,
      documentType,
      documentValues
        ? fillPrintedTexts(words, documentValues, drawn.settings.valueEdits)
        : words
    );
    if (hit?.recordedValue) {
      toast.info(t`Recorded values print as logged and can't be edited.`);
      return false;
    }
    if (hit) focusText(hit.scope, hit.key, { fromPage: hit.exact });
    return hit?.exact ?? false;
  };

  return (
    <div className="relative mx-auto flex h-full w-full max-w-3xl flex-col overflow-hidden">
      {(status === "paused" || status === "failed") && (
        <p className="mb-2 shrink-0 rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive">
          {status === "paused" ? (
            <>
              <Trans>
                This preview is paused because a text changes a figure.
              </Trans>
              {textToChange && (
                <>
                  {" "}
                  <Trans>
                    Please{" "}
                    <button
                      type="button"
                      className="font-medium underline underline-offset-2"
                      onClick={() =>
                        focusText(textToChange.blockId, textToChange.field, {
                          caret: true
                        })
                      }
                    >
                      change it
                    </button>
                    .
                  </Trans>
                </>
              )}
            </>
          ) : (
            <Trans>
              The preview could not be drawn. It shows the last one that was.
            </Trans>
          )}
        </p>
      )}
      {url && (
        <div className="min-h-0 flex-1">
          <Suspense fallback={null}>
            <PreviewPages
              file={url}
              onTextClick={onTextClick}
              onDrawFailed={onDrawFailed}
              onShown={onShown}
              keepMark={pointedAtPage}
            />
          </Suspense>
        </div>
      )}
      {status === "drawing" && (
        <div className="absolute inset-0 flex items-center justify-center bg-background/60 backdrop-blur-[1px]">
          <Spinner className="size-6" />
        </div>
      )}
    </div>
  );
}

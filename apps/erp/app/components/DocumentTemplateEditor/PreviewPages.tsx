// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { registerReactPdfWorker } from "@carbon/files/pdf/worker";
import { cn } from "@carbon/react";
import { useEffect, useRef, useState } from "react";
import { Document, Page, pdfjs } from "react-pdf";
import { useResizeObserver } from "~/hooks/useResizeObserver";
import { type ClickedRun, groupLines, type PageClick } from "./previewClick";
// The text layer is what a click lands on; without its stylesheet its runs
// sit in normal flow instead of over the words they belong to.
import "react-pdf/dist/Page/TextLayer.css";

// Registered here, not in the client entry: this module is lazy, so the PDF
// engine stays out of every page that shows no PDF.
registerReactPdfWorker(pdfjs);

/** A run of text in pdf.js's text layer (not a marked-content wrapper). */
const RUN = ".textLayer span:not(.markedContent)";

function readPage(layer: Element, clicked: Element, file: string): PageClick {
  const elements = [...layer.querySelectorAll(RUN)];
  const { lines, places } = groupLines(
    elements.map((run) => {
      const box = run.getBoundingClientRect();
      return {
        text: run.textContent ?? "",
        left: box.left,
        right: box.right,
        top: box.top,
        height: box.height
      };
    })
  );
  const page = layer.getBoundingClientRect();
  return {
    file,
    lines,
    at: places[elements.indexOf(clicked)] as ClickedRun,
    top: (clicked.getBoundingClientRect().top - page.top) / page.height,
    pageNumber: Number(
      layer.closest("[data-page-number]")?.getAttribute("data-page-number") ?? 1
    )
  };
}

/**
 * The preview PDF drawn with pdf.js, so a click can tell which text it hit:
 * `onTextClick` gets the clicked page's text, line by line, and where in it
 * the click landed. A new file renders out of sight and replaces the shown one
 * once every page is drawn, so the page never blanks or loses its scroll.
 */
export default function PreviewPages({
  file,
  onTextClick,
  onDrawFailed,
  onShown,
  keepMark
}: {
  file: string;
  onDrawFailed: () => void;
  /** A new file has replaced the one on screen. */
  onShown?: (file: string) => void;
  /** Whether the click landed on a text the panel can edit. Without it the
   *  pages are only shown. */
  onTextClick?: (click: PageClick) => boolean;
  /** The clicked run stays outlined only while the panel shows what it prints. */
  keepMark?: boolean;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const width = useResizeObserver(containerRef)?.contentRect.width;
  // The file on screen. A newer `file` is drawn out of sight until it is ready,
  // so `shown` trails `file` on purpose: it is not a stale copy of it.
  // react-doctor-disable-next-line react-doctor/no-derived-useState
  const [shown, setShown] = useState(file);
  // Oldest first: the shown file, then the one being drawn.
  const files = shown === file ? [file] : [shown, file];
  const marked = useRef<Element | null>(null);

  const mark = (run: Element | null) => {
    marked.current?.removeAttribute("data-selected");
    run?.setAttribute("data-selected", "");
    marked.current = run;
  };

  useEffect(() => {
    if (!keepMark) mark(null);
  }, [keepMark]);

  return (
    // oxlint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions -- a shortcut to what the block list and the text picker reach by keyboard
    <div
      ref={containerRef}
      onClick={(e) => {
        const run = (e.target as HTMLElement).closest(RUN);
        const layer = run?.closest(".textLayer");
        if (!run || !layer || !onTextClick) return;
        if (onTextClick(readPage(layer, run, shown))) mark(run);
      }}
      className={cn(
        // The scrollbar's space is always kept. Pages are drawn at this box's
        // width, so a scrollbar that comes and goes redraws them; a page about
        // as tall as the box then brings it back and removes it forever.
        "relative h-full overflow-x-auto overflow-y-scroll",
        onTextClick &&
          "[&_.textLayer_span]:cursor-pointer [&_.textLayer_span:hover]:bg-ring/15",
        // `ring`, not `primary`: the page stays white in dark mode, where the
        // default theme's primary is white too.
        "[&_.textLayer_span[data-selected]]:bg-ring/15 [&_.textLayer_span[data-selected]]:outline-2 [&_.textLayer_span[data-selected]]:outline-ring"
      )}
    >
      {width
        ? files.map((f, index) => (
            <PdfPages
              key={f}
              file={f}
              width={width}
              hidden={index > 0}
              onReady={() => {
                setShown(f);
                onShown?.(f);
              }}
              onFailed={onDrawFailed}
            />
          ))
        : null}
    </div>
  );
}

function PdfPages({
  file,
  width,
  hidden,
  onReady,
  onFailed
}: {
  file: string;
  width: number;
  hidden: boolean;
  onReady: () => void;
  onFailed: () => void;
}) {
  const [numPages, setNumPages] = useState(0);
  const drawn = useRef(0);

  return (
    <div
      aria-hidden={hidden}
      className={cn(hidden && "invisible absolute inset-x-0 top-0")}
    >
      <Document
        file={file}
        loading={null}
        error={null}
        onLoadError={onFailed}
        onSourceError={onFailed}
        onLoadSuccess={(pdf) => {
          drawn.current = 0;
          setNumPages(pdf.numPages);
        }}
      >
        {Array.from({ length: numPages }, (_, index) => (
          <Page
            key={index}
            pageNumber={index + 1}
            width={width}
            renderAnnotationLayer={false}
            loading={null}
            error={null}
            onRenderError={onFailed}
            className="mb-4 bg-white shadow-sm last:mb-0"
            onRenderSuccess={() => {
              drawn.current += 1;
              if (hidden && drawn.current === numPages) onReady();
            }}
          />
        ))}
      </Document>
    </div>
  );
}

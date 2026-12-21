// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { useCarbon } from "@carbon/auth";
import { downloadText, storage } from "@carbon/files";
import {
  CSV_CONTENT_TYPE,
  encodeCsvTable,
  parseCsvFile
} from "@carbon/files/csv";
import {
  Alert,
  AlertDescription,
  Button,
  cn,
  ModalBody,
  ModalDescription,
  ModalHeader,
  ModalTitle,
  Spinner,
  toast
} from "@carbon/react";
import { Trans, useLingui } from "@lingui/react/macro";
import { nanoid } from "nanoid";
import {
  type ReactNode,
  useCallback,
  useEffect,
  useRef,
  useState
} from "react";
import { flushSync } from "react-dom";
import { type FileRejection, useDropzone } from "react-dropzone";
import { LuCircleAlert, LuDownload, LuFileSpreadsheet } from "react-icons/lu";
import { useUser } from "~/hooks/useUser";
import {
  fieldMappings,
  type importSchemas
} from "~/modules/shared/shared.models";
import { useCsvContext } from "./useCsvContext";

/** A template made by the caller instead of a table's import fields. */
export type CsvTemplate = { fileName: string; headers: string[] };

/**
 * Takes a CSV, reads its columns and rows in the browser and stores the file
 * in the company's import folder. The wizard moves on only when both finish
 * for the file still chosen: a file replaced or a wizard closed meanwhile
 * leaves no trace of the earlier one.
 */
export const UploadCSV = ({
  table,
  template,
  title,
  instructions,
  renderFooter,
  onUploaded,
  validateColumns,
  minRows = 2
}: {
  table?: keyof typeof importSchemas;
  template?: CsvTemplate;
  title?: string;
  instructions?: ReactNode;
  /** Place the download action in the caller's footer instead of the template card. */
  renderFooter?: (downloadButton: ReactNode) => ReactNode;
  /** Called once for the current file after both upload and parsing succeed. */
  onUploaded?: (path: string, headers: string[]) => void;
  validateColumns?: (fields: string[]) => string | null;
  /** Fewest data rows a file needs. */
  minRows?: number;
}) => {
  const { t } = useLingui();
  const { carbon } = useCarbon();
  const { company } = useUser();
  const { setFile, setFileColumns, setFirstRows, setFilePath } =
    useCsvContext();
  const [uploading, setUploading] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Each chosen file takes the next number; an answer for an earlier one, or
  // one that arrives after the wizard closed, is dropped.
  const selection = useRef(0);
  useEffect(() => {
    const current = selection;
    return () => {
      current.current += 1;
    };
  }, []);

  const downloadTemplate = useCallback(() => {
    if (template) {
      downloadText(
        encodeCsvTable(template.headers, []),
        template.fileName,
        CSV_CONTENT_TYPE
      );
      return;
    }
    if (!table) return;
    const mapping = fieldMappings[table];
    const fields = Object.values(mapping) as Array<{
      label: string;
      required?: boolean;
      type: "string" | "boolean" | "enum" | "numeric";
      enumData?: {
        description?: string;
        options?: readonly string[];
        fetcher?: unknown;
      };
    }>;
    const headers = fields.map((f) => f.label);
    // Hint row: helps users see required-ness + valid values at a glance.
    // It's a CSV data row (CSV has no comment syntax) — users overwrite it
    // before re-uploading.
    const hints = fields.map((f) => {
      const prefix = f.required ? "REQUIRED" : "optional";
      if (f.type === "enum" && f.enumData?.options) {
        return `${prefix} — one of: ${f.enumData.options.join(" | ")}`;
      }
      if (f.type === "enum" && f.enumData?.fetcher) {
        return `${prefix} — ${f.enumData.description ?? "see your configured options"}`;
      }
      if (f.type === "boolean") return `${prefix} — true | false`;
      if (f.type === "numeric") return `${prefix} — number`;
      return prefix;
    });
    downloadText(
      encodeCsvTable(headers, [hints]),
      `${table}-template.csv`,
      CSV_CONTENT_TYPE
    );
  }, [table, template]);

  const readFile = async (
    file: File
  ): Promise<
    { columns: string[]; rows: Record<string, string>[] } | { error: string }
  > => {
    let parsed: Awaited<ReturnType<typeof parseCsvFile>>;
    try {
      parsed = await parseCsvFile(file);
    } catch {
      return {
        error: t`Could not read this file. Save it as a CSV and try again.`
      };
    }
    const { rows: data, fields } = parsed;

    if (!data || data.length < minRows) {
      return {
        error:
          minRows === 1
            ? t`Add at least one row below the column headings and try again.`
            : t`CSV file must have at least 2 rows.`
      };
    }

    // `<= 1` rejected a legitimate single-column file. It was written as a
    // "this isn't really a CSV" heuristic — PapaParse hands back one field
    // holding the whole line for a non-delimited file — and was unreachable
    // while every import type had two or more mappable fields. Scrap
    // reasons and storage types have exactly one (`name`), so a correct CSV
    // for them is one column wide. The mapping step is what tells the user
    // whether the parse was sane; a bad file simply maps to nothing there.
    const error = validateColumns?.(fields);
    if (error) return { error };
    if (fields.length < 1) {
      return { error: t`Failed to retrieve CSV column data.` };
    }
    return { columns: fields, rows: data as Record<string, string>[] };
  };

  const storeFile = async (
    file: File
  ): Promise<{ path: string } | { error: string }> => {
    if (!carbon) return { error: t`Carbon client not available` };
    if (table) toast.info(t`Uploading ${file.name}`);
    const fileName = `${company.id}/imports/${nanoid()}.csv`;
    const { data, error } = await storage(carbon)
      .company(company.id)
      .upload(fileName, file);
    if (error) return { error: t`Failed to upload CSV file.` };
    return { path: data.path };
  };

  const onDrop = async (acceptedFiles: File[], rejected: FileRejection[]) => {
    const file = acceptedFiles[0];
    if (!file || rejected.length > 0) {
      const tooLarge = rejected.some(({ errors }) =>
        errors.some(({ code }) => code === "file-too-large")
      );
      setError(
        tooLarge
          ? t`Choose a CSV file of 5 MB or less.`
          : t`Choose one CSV file. Save spreadsheets as .csv before uploading.`
      );
      return;
    }
    if (!carbon) {
      toast.error(t`Carbon client not available`);
      return;
    }

    const chosen = ++selection.current;
    flushSync(() => {
      setUploading(true);
      setLoading(true);
      setError(null);
    });
    const [read, stored] = await Promise.all([readFile(file), storeFile(file)]);
    if (chosen !== selection.current) return;

    setUploading(false);
    setLoading(false);
    if ("error" in read || "error" in stored) {
      setError(
        "error" in read ? read.error : (stored as { error: string }).error
      );
      setFile(null);
      setFileColumns(null);
      setFirstRows(null);
      setFilePath(null);
      return;
    }
    // All four at once: the wizard moves on with one file's columns, rows
    // and stored copy, never a mix.
    flushSync(() => {
      setFile(file);
      setFilePath(stored.path);
      setFirstRows(read.rows);
      setFileColumns(read.columns);
      onUploaded?.(stored.path, read.columns);
    });
  };

  const { getRootProps, getInputProps, isDragActive, isDragReject } =
    useDropzone({
      onDrop,
      accept: { "text/csv": [".csv"] },
      maxFiles: 1,
      maxSize: 5 * 1024 * 1024, // 5MB
      disabled: uploading
    });

  const downloadButton = (
    <Button
      variant="secondary"
      size="md"
      leftIcon={<LuDownload />}
      onClick={downloadTemplate}
    >
      <Trans>Download template</Trans>
    </Button>
  );

  return (
    <>
      <ModalHeader>
        <ModalTitle className="max-md:whitespace-normal">
          {title ?? <Trans>Upload CSV</Trans>}
        </ModalTitle>

        {!instructions && (
          <ModalDescription>
            <Trans>Please upload a CSV file of your data</Trans>
          </ModalDescription>
        )}
      </ModalHeader>
      <ModalBody>
        {instructions}
        {!renderFooter && (
          <div className="mt-1 mb-4 flex flex-wrap items-center justify-between gap-4 rounded-md border bg-muted/40 px-4 py-3">
            <div className="flex min-w-0 items-center gap-3">
              <div className="flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-md border bg-background">
                <LuFileSpreadsheet className="h-4 w-4 text-muted-foreground" />
              </div>
              <div className="flex min-w-0 flex-col">
                <span className="text-sm font-medium">
                  <Trans>Need the right columns?</Trans>
                </span>
                <span className="text-xs text-muted-foreground">
                  {template ? (
                    <Trans>Column headings only</Trans>
                  ) : (
                    <Trans>Hints in the first row</Trans>
                  )}
                </span>
              </div>
            </div>
            {downloadButton}
          </div>
        )}
        <div
          {...getRootProps({
            role: "button",
            "aria-label": t`Choose a CSV file`
          })}
          className={cn(
            "w-full border-2 border-dashed rounded-md flex items-center justify-center text-muted-foreground hover:border-primary hover:text-foreground cursor-pointer focus-visible:border-primary focus-visible:text-foreground hover:bg-primary/5 focus-visible:outline-none",
            instructions ? "min-h-28" : "h-[200px] mb-8",
            isDragActive
              ? "border-primary text-foreground bg-primary/5"
              : "border-muted",
            isDragReject && "border-destructive"
          )}
        >
          <div className="text-center flex items-center justify-center flex-col text-xs">
            <input {...getInputProps()} />

            {loading ? (
              <div className="flex space-x-1 items-center">
                <Spinner />
                <span>
                  <Trans>Loading...</Trans>
                </span>
              </div>
            ) : (
              <div>
                {instructions ? (
                  <p className="text-sm font-medium text-foreground">
                    <Trans>Drop a CSV here or click to browse</Trans>
                  </p>
                ) : (
                  <p>
                    <Trans>Drop your file here, or click to browse.</Trans>
                  </p>
                )}
                <span>
                  <Trans>5MB file limit</Trans>
                </span>
              </div>
            )}
          </div>
        </div>
        {error && (
          <Alert variant="destructive" className="mt-3">
            <LuCircleAlert />
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}
      </ModalBody>
      {renderFooter?.(downloadButton)}
    </>
  );
};

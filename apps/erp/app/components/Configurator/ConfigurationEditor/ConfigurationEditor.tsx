// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  Badge,
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  HStack,
  IconButton,
  MENU_ITEM_SHORTCUTS,
  Modal,
  ModalContent,
  ModalTitle,
  toastError,
  useDisclosure,
  useMode
} from "@carbon/react";
import { Trans, useLingui } from "@lingui/react/macro";
import type { OnMount } from "@monaco-editor/react";
import Editor from "@monaco-editor/react";
import type * as Monaco from "monaco-editor";
import {
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useState
} from "react";
import {
  LuEllipsisVertical,
  LuPlay,
  LuSave,
  LuSquareFunction,
  LuTrash2
} from "react-icons/lu";
import { useFetcher, useParams } from "react-router";
import type {
  Configuration,
  Parameter,
  ParameterInput
} from "~/components/Configurator/types";
import { typeMap } from "~/components/Configurator/types";
import {
  configureMonaco,
  convertTypescriptToJavaScript,
  generateDefaultCode,
  generateTypeDefinitions,
  getDefaultValue
} from "~/components/Configurator/utils";
import { ConfirmDelete } from "~/components/Modals";
import type { action } from "~/routes/x+/part+/$itemId.rule";
import { path } from "~/utils/path";
import ParameterPanel from "./ParameterPanel";

interface ConfiguratorProps {
  configuration: Configuration;
  parameters: ParameterInput[];
  open: boolean;
  onClose: () => void;
  /** The item the rule belongs to; the route's `itemId` when not given. */
  itemId?: string;
  /** One muted line under the title, such as who the rule belongs to. */
  note?: ReactNode;
}

export default function Configurator({
  configuration,
  open,
  parameters,
  onClose,
  itemId,
  note
}: ConfiguratorProps) {
  return (
    <Modal
      open={open}
      onOpenChange={(open) => {
        if (!open) {
          onClose();
        }
      }}
    >
      <ModalContent size="xxxlarge" className="p-0 gap-0 h-[90dvh]">
        <ConfiguratorBody
          configuration={configuration}
          parameters={parameters}
          onClose={onClose}
          itemId={itemId}
          note={note}
        />
      </ModalContent>
    </Modal>
  );
}

function ConfiguratorBody({
  configuration,
  parameters: defaultParameters,
  onClose,
  itemId: givenItemId,
  note
}: Omit<ConfiguratorProps, "open">) {
  const { t } = useLingui();
  const { code: defaultCode, defaultValue, label, returnType } = configuration;
  const isActive = !!defaultCode;

  const mode = useMode();

  const [output, setOutput] = useState<string>("");
  const [parameters, setParameters] = useState<Parameter[]>(
    defaultParameters.map((param) => ({
      name: param.key,
      type: param.dataType,
      value: getDefaultValue(param.dataType, param.listOptions),
      config:
        param.dataType === "list"
          ? { options: param.listOptions ?? [] }
          : undefined
    }))
  );

  useEffect(() => {
    setParameters((prev) =>
      defaultParameters.map((param) => ({
        name: param.key,
        type: param.dataType,
        value:
          prev.find((p) => p.name === param.key)?.value ||
          getDefaultValue(param.dataType, param.listOptions),
        config:
          param.dataType === "list"
            ? { options: param.listOptions ?? [] }
            : undefined
      }))
    );
  }, [defaultParameters]);

  const [code, setCode] = useState(
    generateDefaultCode(parameters, returnType, defaultCode, defaultValue)
  );
  const [editor, setEditor] =
    useState<Monaco.editor.IStandaloneCodeEditor | null>(null);
  const [monaco, setMonaco] = useState<typeof Monaco | null>(null);

  const lockedLines = useMemo(() => {
    const baseLockedLines = 8; // For the function declaration and closing lines
    const totalLockedLines = baseLockedLines + parameters.length;

    return totalLockedLines;
  }, [parameters]);

  useEffect(() => {
    if (editor && monaco) {
      editor.onDidChangeCursorSelection(() => {
        const selectionInLockedRange = editor
          .getSelections()
          ?.some((selection) => {
            return selection.intersectRanges(
              new monaco.Range(1, 0, lockedLines + 1, 0)
            );
          });
        editor.updateOptions({
          readOnly: selectionInLockedRange,
          readOnlyMessage: { value: "Cannot edit locked lines." }
        });
      });
    }
  }, [editor, monaco, lockedLines]);

  const handleEditorDidMount: OnMount = (editor, monaco) => {
    setEditor(editor);
    setMonaco(monaco);

    // Configure Monaco
    configureMonaco(monaco);

    // Add initial type definitions
    const typeDefinitions = generateTypeDefinitions(parameters, returnType);
    monaco.languages.typescript.javascriptDefaults.addExtraLib(
      typeDefinitions,
      "parameters.d.ts"
    );

    editor.onDidChangeCursorSelection(() => {
      const selectionInLockedRange = editor
        .getSelections()
        ?.some((selection) => {
          return selection.intersectRanges(
            new monaco.Range(1, 0, lockedLines + 1, 0)
          );
        });

      editor.updateOptions({
        readOnly: selectionInLockedRange,
        readOnlyMessage: { value: "Cannot edit locked lines." }
      });
    });
  };

  // Update type definitions when parameters change
  useEffect(() => {
    if (monaco && editor) {
      const typeDefinitions = generateTypeDefinitions(parameters, returnType);
      monaco.languages.typescript.javascriptDefaults.addExtraLib(
        typeDefinitions,
        "parameters.d.ts"
      );

      // Trigger a re-validation of the model
      const model = editor.getModel();
      if (model) {
        monaco.editor.setModelMarkers(model, "typescript", []);
      }
    }
  }, [parameters, monaco, editor, returnType]);

  const params = useParams();
  const itemId = givenItemId ?? params.itemId;
  if (!itemId) throw new Error("Could not find itemId");
  const fetcher = useFetcher<typeof action>();

  const getCodeToSave = () => {
    const lines = code.split("\n");
    const startLine = lockedLines;
    let endLine = lines.length - 1;

    // Find the closing brace of the configure function
    let braceCount = 0;
    for (let i = startLine; i < lines.length; i++) {
      const line = lines[i];
      braceCount += (line.match(/{/g) || []).length;
      braceCount -= (line.match(/}/g) || []).length;
      if (braceCount === -1) {
        endLine = i;
        break;
      }
    }

    const storedCode = lines.slice(startLine, endLine).join("\n").trim();
    return storedCode;
  };

  const handleSave = () => {
    const formData = new FormData();
    formData.append("code", getCodeToSave());
    formData.append("field", configuration.field);
    fetcher.submit(formData, {
      method: "post",
      action: path.to.configurationRule(itemId)
    });
  };

  useEffect(() => {
    if (fetcher.data?.success === false) {
      toastError(t`Failed to save configuration rule`, fetcher.data);
    }

    if (fetcher.data?.success === true) {
      onClose();
    }
    // oxlint-disable-next-line react/exhaustive-deps -- suppressed due to migration
  }, [fetcher.data]);

  const runCode = useCallback(async () => {
    try {
      // The stored body, transpiled exactly as get-method transpiles it.
      const jsCode = await convertTypescriptToJavaScript(getCodeToSave());

      // Create parameters object from the panel
      const parametersObj = parameters.reduce(
        (acc, v) => {
          if (v.type === "material") {
            acc[v.name] = v.value;
          } else {
            acc[v.name] =
              v.type === "numeric"
                ? Number(v.value)
                : v.type === "boolean"
                  ? v.value === "true"
                  : v.value;
          }
          return acc;
        },
        {} as Record<string, any>
      );

      // Rules run in the same QuickJS sandbox as get-method, never in this page's engine.
      const { runConfigurationRule } =
        await import("@carbon/database/configuration-rule");
      const result: any = await runConfigurationRule(jsCode, parametersObj);

      // Verify return type
      if (returnType.type === "list") {
        if (!Array.isArray(result)) {
          throw new Error("Expected return type to be an array");
        }
        if (returnType.listOptions) {
          const invalidValue = result.find(
            (value) => !returnType.listOptions?.includes(value)
          );
          if (invalidValue) {
            throw new Error(
              `Invalid value "${invalidValue}" in array. Must be one of: ${returnType.listOptions.join(
                ", "
              )}`
            );
          }
        }
      } else if (returnType.type === "enum") {
        if (Array.isArray(result)) {
          throw new Error(
            "Expected return type to be a single value, not an array"
          );
        }
        if (
          returnType.listOptions &&
          !returnType.listOptions.includes(result)
        ) {
          throw new Error(
            `Invalid value "${result}". Must be one of: ${returnType.listOptions.join(
              ", "
            )}`
          );
        }
      } else {
        const actualType = typeof result;
        if (actualType !== typeMap[returnType.type]) {
          throw new Error(
            `Expected return type ${returnType.type}, but got ${actualType}`
          );
        }
      }

      setOutput(`Result: ${JSON.stringify(result)}`);
    } catch (error) {
      setOutput(`Error: ${(error as Error).message}`);
    }
    // oxlint-disable-next-line react/exhaustive-deps -- getCodeToSave reads code and parameters
  }, [code, parameters, returnType]);

  const deleteDialog = useDisclosure();

  return (
    <>
      <div className="flex items-center justify-between p-5 pr-14">
        <div className="flex min-w-0 flex-col gap-1">
          <ModalTitle>{t`Configure ${label}`}</ModalTitle>
          {note && <p className="text-xs text-muted-foreground">{note}</p>}
        </div>
        <HStack>
          <Badge variant={isActive ? "green" : "gray"}>
            {isActive ? <Trans>Active</Trans> : <Trans>Inactive</Trans>}
            <LuSquareFunction className="ml-1" />
          </Badge>

          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <IconButton
                icon={<LuEllipsisVertical />}
                variant="secondary"
                size="sm"
                aria-label={t`Actions`}
              />
            </DropdownMenuTrigger>
            <DropdownMenuContent>
              <DropdownMenuItem
                shortcut={MENU_ITEM_SHORTCUTS.delete}
                destructive
                disabled={!isActive}
                onClick={deleteDialog.onOpen}
              >
                <LuTrash2 className="mr-2 h-4 w-4" />
                <Trans>Delete Rule</Trans>
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </HStack>
      </div>

      <div className="flex-1 flex h-full border-t">
        <div className="flex-1 w-2/3 border-r">
          <div className="h-full">
            <Editor
              height="100%"
              defaultLanguage="javascript"
              value={code}
              onChange={(value) => setCode(value || "")}
              theme={mode === "light" ? "vs-light" : "vs-dark"}
              onMount={handleEditorDidMount}
              options={{
                minimap: { enabled: false },
                fontSize: 14,
                suggest: {
                  showProperties: true,
                  showValues: true,
                  preview: true
                },
                quickSuggestions: true,
                snippetSuggestions: "inline",
                formatOnType: true,
                formatOnPaste: true
              }}
            />
          </div>
        </div>

        <div className="w-1/3 flex flex-col bg-background">
          <ParameterPanel parameters={parameters} onChange={setParameters} />
          <div className="p-4 border-t space-y-2">
            <Button
              onClick={runCode}
              className="w-full"
              leftIcon={<LuPlay />}
              variant="secondary"
            >
              <Trans>Run Test</Trans>
            </Button>
            <Button
              onClick={handleSave}
              className="w-full"
              leftIcon={<LuSave />}
              variant="primary"
              isDisabled={fetcher.state !== "idle"}
              isLoading={fetcher.state !== "idle"}
            >
              <Trans>Save & Close</Trans>
            </Button>

            <div className="font-mono mt-4 p-2 bg-accent rounded min-h-[100px] max-h-[300px] max-w-[395px] overflow-auto whitespace-pre-wrap">
              {output}
            </div>
          </div>
        </div>
      </div>
      {isActive && (
        <ConfirmDelete
          isOpen={deleteDialog.isOpen}
          action={path.to.deleteConfigurationRule(itemId, configuration.field)}
          name={label}
          text={t`Are you sure you want to deactivate the ${label} configuration rule?`}
          onCancel={deleteDialog.onClose}
          onSubmit={() => {
            deleteDialog.onClose();
            onClose();
          }}
        />
      )}
    </>
  );
}

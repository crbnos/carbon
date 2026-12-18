// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Input, type InputProps } from "@carbon/react";
import { type Ref, useImperativeHandle, useRef } from "react";

export interface VariableInputHandle {
  /** Put a `{token}` where the caret is (at the end when the field never had one). */
  insert: (snippet: string) => void;
}

/** `value` with `snippet` in place of the text from `start` to `end`, and the caret after it. */
export function insertAt(
  value: string,
  snippet: string,
  start: number,
  end = start
): { value: string; caret: number } {
  const from = Math.min(start, value.length);
  const to = Math.max(from, Math.min(end, value.length));
  return {
    value: value.slice(0, from) + snippet + value.slice(to),
    caret: from + snippet.length
  };
}

/**
 * A one-line field that takes a variable at its caret, as the text panel's
 * `WordInput` does. It stays a plain input: a label prints the value as typed.
 */
export function VariableInput({
  value,
  onChange,
  handleRef,
  ...props
}: Omit<InputProps, "value" | "onChange" | "onSelect"> & {
  value: string;
  onChange: (value: string) => void;
  handleRef: Ref<VariableInputHandle>;
}) {
  const input = useRef<HTMLInputElement>(null);
  // An input keeps its selection when the menu takes focus, but has none until
  // the user puts the caret in it.
  const caret = useRef<[number, number] | null>(null);

  useImperativeHandle(
    handleRef,
    () => ({
      insert: (snippet) => {
        const [start, end] = caret.current ?? [value.length, value.length];
        const next = insertAt(value, snippet, start, end);
        onChange(next.value);
        caret.current = [next.caret, next.caret];
        requestAnimationFrame(() => {
          const el = input.current;
          if (!el) return;
          el.focus({ preventScroll: true });
          el.setSelectionRange(next.caret, next.caret);
        });
      }
    }),
    [value, onChange]
  );

  return (
    <Input
      {...props}
      ref={input}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      onSelect={(e) => {
        const el = e.currentTarget;
        caret.current = [
          el.selectionStart ?? el.value.length,
          el.selectionEnd ?? el.value.length
        ];
      }}
    />
  );
}

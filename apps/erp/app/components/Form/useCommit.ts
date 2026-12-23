// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { useCallback, useEffect, useRef } from "react";

/**
 * Calls `onChange` with the value once it differs from the last one sent:
 * `commit` sends the value of this render, `commitAfterRender` the value of
 * the next render, after a state update.
 */
export function useCommit<T>(value: T, onChange?: (value: T) => void) {
  const json = JSON.stringify(value);
  const sent = useRef(json);
  const pending = useRef(false);
  const latest = useRef({ value, json, onChange });
  // Declared before the effect below, which commits what this one stores.
  useEffect(() => {
    latest.current = { value, json, onChange };
  });
  // Reads only refs, so one function serves every render.
  const commit = useCallback(() => {
    const { value, json, onChange } = latest.current;
    if (!onChange || json === sent.current) return;
    pending.current = false;
    sent.current = json;
    onChange(value);
  }, []);
  useEffect(() => {
    if (!pending.current) return;
    pending.current = false;
    commit();
  }, [json, commit]);
  return {
    commit,
    commitAfterRender: () => {
      pending.current = true;
    }
  };
}

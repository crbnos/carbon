// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  createContext,
  type ReactNode,
  useContext,
  useMemo,
  useState
} from "react";
import type { RowKey } from "./model";

/** A field being typed in the editor, before it joins the changes on blur. */
export type Typing = { key: RowKey; field: string; value: unknown };

const TypingContext = createContext<Typing | null>(null);
const SetTypingContext = createContext<(typing: Typing | null) => void>(
  () => undefined
);

/**
 * What is being typed in the method editor, so the shop floor preview follows
 * each keystroke. The setter has its own context: the fields that type never
 * render again for it.
 */
export function TypingProvider({ children }: { children: ReactNode }) {
  const [typing, setTyping] = useState<Typing | null>(null);
  return (
    <SetTypingContext.Provider value={setTyping}>
      <TypingContext.Provider value={typing}>{children}</TypingContext.Provider>
    </SetTypingContext.Provider>
  );
}

/** The field being typed now, or null. */
export function useTyping() {
  return useContext(TypingContext);
}

/** Reports a field's typing for one row; null when it is done. */
export function useReportTyping(key: RowKey) {
  const setTyping = useContext(SetTypingContext);
  return useMemo(
    () => ({
      type: (field: string, value: unknown) => setTyping({ key, field, value }),
      done: () => setTyping(null)
    }),
    [key, setTyping]
  );
}

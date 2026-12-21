// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { useCallback, useRef, useState } from "react";

/** Runs saves one at a time, in the order they are asked for. */
export function createSaveQueue() {
  let last: Promise<unknown> = Promise.resolve();
  return <Result>(save: () => PromiseLike<Result>): Promise<Result> => {
    const result = last.then(save);
    // A save that fails says so to its caller; the next one still runs.
    last = result.catch(() => {});
    return result;
  };
}

/**
 * For a grid whose cells each save on their own: a row's first save inserts it
 * and the others update it, so an update that overtakes the insert finds no row
 * and is lost. `isSaving` goes on the grid as `aria-busy`.
 */
export function useSaveQueue() {
  const queue = useRef(createSaveQueue());
  const [waiting, setWaiting] = useState(0);
  const save = useCallback(
    async <Result>(run: () => PromiseLike<Result>): Promise<Result> => {
      setWaiting((count) => count + 1);
      try {
        return await queue.current(run);
      } finally {
        setWaiting((count) => count - 1);
      }
    },
    []
  );
  return { save, isSaving: waiting > 0 };
}

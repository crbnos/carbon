// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { useAction } from "@carbon/query";
import { useRef, useState } from "react";
import type { z } from "zod";
import type { action as savePartialIdTagsAction } from "#/routes/x+/partial-id-tags.new";
import type { partialIdTagsValidator } from "#/services/models";
import { createTagSaveGate, tagSaveOutcome } from "#/utils/partialIdTags";
import { path } from "#/utils/path";

type TagRequest = {
  body: Omit<
    z.infer<typeof partialIdTagsValidator>,
    "saveKey" | "productionQuantityId"
  >;
  /** The printer the tags go to; null when the operator chose Download. */
  printerName: string | null;
};

/**
 * The second request of a Log Completed with tags on: the tags of this log,
 * taken as it is submitted, saved once the quantity is logged. The tag list
 * takes and saves at once, for a log made without tags. Try again sends
 * exactly these, never the quantity. One save is in flight at a time
 * (`createTagSaveGate`): the router may render the busy state late, or never,
 * so a second tap is refused as it is tapped.
 */
export function usePartialIdTagSave() {
  // The key is made once per log: Try again sends the same one, so a save
  // whose answer was lost answers its tags rather than saving them twice.
  const [request, setRequest] = useState<
    (TagRequest & { saveKey: string }) | null
  >(null);
  // The same request for `save`, read now: the tag list takes and saves in
  // one handler, before the state above renders.
  const taken = useRef<(TagRequest & { saveKey: string }) | null>(null);
  // The log the tags are of, from the log's answer; Try again sends it again.
  const productionQuantityId = useRef<string | null>(null);
  const [gate] = useState(createTagSaveGate);
  const [isSaving, setIsSaving] = useState(false);
  const action = useAction<typeof savePartialIdTagsAction>({
    onSettled: () => {
      gate.settle();
      setIsSaving(false);
    }
  });

  const save = () => {
    const current = taken.current;
    if (!current || !gate.open()) return;
    setIsSaving(true);
    action.submit(
      {
        ...current.body,
        saveKey: current.saveKey,
        // Null only if the log's answer named no log: the route refuses it.
        productionQuantityId: productionQuantityId.current
      },
      {
        method: "post",
        action: path.to.partialIdTagsNew,
        encType: "application/json"
      }
    );
  };

  const outcome = tagSaveOutcome({ isSaving, answer: action.data });

  return {
    /** Takes the tags of this log, as the log is submitted. */
    take: (tags: TagRequest) => {
      productionQuantityId.current = null;
      const next = { ...tags, saveKey: crypto.randomUUID() };
      taken.current = next;
      setRequest(next);
    },
    /** The first save, once the log answered with the row it recorded. */
    saveLog: (logged: string | null) => {
      productionQuantityId.current = logged;
      save();
    },
    /** Try again: the same tags of the same log. */
    save,
    /** For rendering: Close is disabled while a save is in flight. */
    isSaving,
    /** For a handler: no save is in flight, read now rather than at the last render. */
    isSettled: () => !gate.inFlight,
    outcome,
    printerName: request?.printerName ?? null
  };
}

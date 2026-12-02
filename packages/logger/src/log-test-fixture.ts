// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { configureSync, type LogRecord } from "@logtape/logtape";
import { createLogRecorder } from "@logtape/testing";

const recorder = createLogRecorder();
let recording = false;

/** From here on, keeps every Carbon log record instead of printing it. A
 *  second call drops what was kept: call it in `beforeEach`. */
export function recordLogs(): void {
  recorder.clear();
  if (recording) return;
  recording = true;
  configureSync({
    reset: true,
    sinks: { recorder: recorder.sink },
    loggers: [
      { category: ["carbon"], lowestLevel: "trace", sinks: ["recorder"] },
      { category: ["logtape", "meta"], lowestLevel: "error", sinks: [] }
    ]
  });
}

export const recordedLogs = (): readonly LogRecord[] => recorder.records;

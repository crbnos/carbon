// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { z } from "zod";

const resizableConfig = z
  .object({ layout: z.array(z.number()).optional() })
  .default({ layout: undefined });
type ResizableConfig = z.infer<typeof resizableConfig>;

function getCookieValue(
  cookieHeader: string | null,
  cookieName: string
): ResizableConfig {
  const cookieValue = cookieHeader?.split(`${cookieName}=`)[1]?.split(";")[0];
  if (!cookieValue) {
    return { layout: undefined };
  }
  try {
    const json = JSON.parse(cookieValue);
    return resizableConfig.parse(json);
    // oxlint-disable-next-line no-unused-vars -- suppressed due to migration
  } catch (e) {
    return { layout: undefined };
  }
}

//run page
const runResizableName = "resizable-panels:run";

export async function getResizableGanttSettings(
  request: Request
): Promise<ResizableConfig> {
  const cookieHeader = request.headers.get("Cookie");
  return getCookieValue(cookieHeader, runResizableName);
}

export async function setResizableGanttSettings(
  document: Document,
  layout: number[]
) {
  document.cookie = `${runResizableName}=${JSON.stringify({ layout })}`;
}

// The method editor's list and editor panes. A cookie, so the server paints
// the saved sizes and a collapsed pane: the panel library's own copy is read
// only once the page hydrates, and the panes jumped.
const methodEditorResizableName = "resizable-panels:method-editor";

export function getMethodEditorLayout(request: Request): number[] | undefined {
  return getCookieValue(
    request.headers.get("Cookie"),
    methodEditorResizableName
  ).layout;
}

export function setMethodEditorLayout(document: Document, layout: number[]) {
  document.cookie = `${methodEditorResizableName}=${JSON.stringify({ layout })}; path=/; max-age=31536000; samesite=lax`;
}

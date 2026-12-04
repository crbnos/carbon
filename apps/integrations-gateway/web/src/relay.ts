// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The gateway's browser script. Built into internal/web/static/relay.js
// (`make relay`) and served from the Go binary.
//
// Embed mode: the panel page nests an instance's Onshape panel in an iframe.
// Onshape sees the gateway page as its extension, so the gateway sends the
// panel's one startup message (`applicationInit`) itself, and forwards
// messages both ways for panel features that may need them later. The nested
// panel's own copy of `applicationInit` is addressed to Onshape's origin and
// never reaches this page.
//
// Choose mode: remembers the user's choice per Onshape company and, best
// effort, applies it the next time the Onshape company cannot decide.

type Init = {
  documentId: string | null;
  workspaceId: string | null;
  elementId: string | null;
};

type EmbedConfig = {
  mode: "embed";
  server?: string;
  instanceId: string;
  instanceOrigin: string;
  companyId?: string;
  chosen?: boolean;
  init: Init;
};

type ChooseReason =
  | "both"
  | "lookup-failed"
  | "no-company"
  | "not-connected"
  | "unknown-instance";

type ChooseConfig = {
  mode: "choose";
  reason: ChooseReason;
  companyId?: string;
};

type Config = EmbedConfig | ChooseConfig;

const KEY_PREFIX = "carbon-gateway:instance:";

function read(key: string): string | null {
  try {
    return window.localStorage.getItem(KEY_PREFIX + key);
  } catch {
    return null;
  }
}

function write(key: string, value: string): void {
  try {
    window.localStorage.setItem(KEY_PREFIX + key, value);
  } catch {
    // Storage blocked: the choice lasts for this page only.
  }
}

function remember(companyId: string | undefined, instanceId: string): void {
  if (companyId) write(companyId, instanceId);
  write("last", instanceId);
}

function embed(cfg: EmbedConfig): void {
  const frame = document.getElementById("panel") as HTMLIFrameElement | null;
  if (!frame) return;
  if (cfg.chosen) remember(cfg.companyId, cfg.instanceId);

  // Only a page Onshape framed has a parent to talk to; opened directly in a
  // tab, there is nothing to tell.
  const server = cfg.server;
  const onshape = server && window.parent !== window ? window.parent : null;
  if (onshape && server) {
    onshape.postMessage(
      {
        documentId: cfg.init.documentId,
        workspaceId: cfg.init.workspaceId,
        elementId: cfg.init.elementId,
        messageName: "applicationInit"
      },
      server
    );
  }

  window.addEventListener("message", (event: MessageEvent) => {
    const panel = frame.contentWindow;
    if (
      onshape &&
      server &&
      event.source === onshape &&
      event.origin === server
    ) {
      panel?.postMessage(event.data, cfg.instanceOrigin);
      return;
    }
    if (
      onshape &&
      server &&
      panel &&
      event.source === panel &&
      event.origin === cfg.instanceOrigin
    ) {
      onshape.postMessage(event.data, server);
    }
  });
}

function choose(cfg: ChooseConfig): void {
  const links =
    document.querySelectorAll<HTMLAnchorElement>("a[data-instance]");
  links.forEach((link) => {
    link.addEventListener("click", () => {
      const id = link.dataset.instance;
      if (id) remember(cfg.companyId, id);
    });
  });

  if (cfg.reason === "not-connected" || cfg.reason === "unknown-instance")
    return;
  // A company's own memory first; the last choice only when Onshape named no
  // company at all.
  const remembered =
    cfg.reason === "no-company"
      ? read("last")
      : cfg.companyId
        ? read(cfg.companyId)
        : null;
  if (!remembered) return;
  let target: HTMLAnchorElement | null = null;
  links.forEach((link) => {
    if (link.dataset.instance === remembered) target = link;
  });
  if (!target) return;
  const url = new URL((target as HTMLAnchorElement).href, window.location.href);
  url.searchParams.set("remembered", "1");
  window.location.replace(url.toString());
}

function main(): void {
  const root = document.getElementById("gateway");
  if (!root) return;
  const raw = root.getAttribute("data-config");
  if (!raw) return;
  let cfg: Config;
  try {
    cfg = JSON.parse(raw) as Config;
  } catch {
    return;
  }
  if (cfg.mode === "embed") embed(cfg);
  else if (cfg.mode === "choose") choose(cfg);
}

main();

# Local relay test

The go/no-go for the gateway: does the Onshape v2 panel work nested in a gateway page inside Onshape? Run 2026-11-20/21 on a developer machine, on branch `feat/integrations-gateway-instance` (off main 2f5b652498), while the gateway was still its own repository.

## Setup

Three origins, nested like production (Onshape → gateway → instance panel):

- Stand-in for Onshape: `go run ./cmd/fakeonshape` at http://localhost:4200. It loads the extension URL with Onshape's parameters, waits for `applicationInit` from the extension and answers with `applicationInit` and `SELECTION`, as Onshape's client does.
- Gateway: http://localhost:4000, `GATEWAY_INSTANCES` pointing US at the instance under test and EU at a fake on :4101, `GATEWAY_EXTRA_FRAME_ANCESTORS=http://localhost:4200` so the stand-in may frame it and act as `server`.
- Instances: a fake (`cmd/fakeinstance`) that answers lookups by Onshape company id and serves a stub panel with the real panel's contract (posts `applicationInit` to its parent addressed to `server`, opens a same-origin popup that posts a token back); and the real local Carbon at http://localhost:3000 (`crbn up --no-portless`) with `INTEGRATIONS_GATEWAY_SECRET=dev-us` and `INTEGRATIONS_GATEWAY_ORIGINS="http://localhost:4000 http://localhost:4200"`.
- One command: `apps/integrations-gateway/scripts/local-sim.sh` (fakes only), or the same with `US_URL=http://localhost:3000` (real Carbon as US). Stop with `apps/integrations-gateway/scripts/local-sim-stop.sh`.
- Browser: Chrome, driven through the Claude in Chrome extension. Pages at http://localhost:4200/?companyId=<id>.

## Results with fake instances (2026-11-21, Chrome)

| Case | URL | Expected | Seen |
| --- | --- | --- | --- |
| Unique match | `?companyId=c1` (US yes, EU no) | US panel embedded, no choice, no switch link | Pass. Nested depth 2 in the panel. |
| applicationInit | same | The stand-in receives exactly one `applicationInit`, from the gateway, with document, workspace and element ids | Pass. `__gotInit` = 1, ids correct. The nested panel's own copy never arrived (addressed to the Onshape origin, dropped by the browser). |
| Relay down | same | The stand-in's `applicationInit` reply and `SELECTION` reach the nested panel | Pass. Both listed under "Messages received" in the panel, origin http://localhost:4000. |
| Popup | click Sign in in the nested panel | A popup opens from the nested frame and posts a token back to it | Pass. "token received: t-…" shown in the panel. |
| Both connected | `?companyId=both` | Choice page "Which Carbon?" with two options | Pass. |
| Explicit choice | click Carbon EU | EU panel embedded with "Switch to Carbon US" | Pass. |
| Remembered | `?companyId=both` again | EU embedded directly, no choice | Pass (localStorage per Onshape company). |
| Not connected | `?companyId=nobody` | "Carbon isn't connected to this Onshape company yet" with admin links | Pass. |
| Lookup failure | `?companyId=fail` (US 500, EU no) | "Choose your Carbon", no error page; failure counted on /healthz | Pass. |
| No company id | `?companyId=none` | Choice, with the browser's last choice applied | Pass: redirected to EU, the last choice. |
| Dark theme | `?companyId=c2&theme=dark` | Dark gateway page around the panel | Pass. |

Gateway log lines carried `mode`, `instance`, `chosen`, `remembered` and `reason`; no query strings.

## Results with the real local Carbon panel (2026-11-21, Chrome)

The instance: worktree `carbon-feat-integrations-gateway` on `crbn up --no-portless --all --no-hibernate`, localhost:3000, with the two migrations applied and the gateway env set. No Onshape v2 connection existed yet (it needs the Onshape account holder's consent), so an `onshape-v2` row with `onshapeCompanyIds: ["c1","both"]` and no tokens was inserted in the worktree database, enough for the lookup and the panel's sign-in, not for a push.

| Check | Seen |
| --- | --- |
| Panel CSP | `frame-ancestors https://onshape.com https://*.onshape.com http://localhost:4000 http://localhost:4200` (from `INTEGRATIONS_GATEWAY_ORIGINS`). |
| Lookup route, unsigned | 401 `{"error":"unauthorized"}`. |
| Lookup route, signed, timestamp 400 s old | 401 (`stale-timestamp` in the ERP log). |
| Lookup route, signed, first run | 500: `operator does not exist: json @> unknown`. `companyIntegration.metadata` is `json`, so PostgREST's containment filter fails. Fixed with the SQL function `onshape_panel_connection_exists` (migration `20261204232024`), called over RPC. |
| Lookup route, signed, after the fix | `c1` → `{"connected":true}`, `nobody` → `{"connected":false}`, `both` → `{"connected":true}`. |
| Gateway with the real instance as US | `?companyId=c1`: the real panel embedded straight from the lookup, no choice page, no switch link. |
| Real panel nested | Renders inside the gateway inside the stand-in: "Push / Releases" tabs, company name, "Open this panel from Onshape" (the stand-in's origin is not an Onshape origin, as expected). |
| Sign in | "Sign in to Carbon" opened the popup from the nested frame; with the ERP session already on localhost:3000, `/onshape/auth` posted the token to the panel, which called `/panel/me` (200) and loaded signed in. ERP log: `GET 200 /onshape/auth`, `GET 200 /api/integrations/onshape/panel/me`. |
| Status | `panel/status` 422 "Onshape is not connected for this company": the inserted row has no tokens. Expected. A real connection is needed for part status and a push. |
| Reload | The panel stayed signed in (sessionStorage in the nested frame). |

So the relay holds with the real panel: nesting, CSP, popup sign-in and the API calls from the nested panel. What remains is Onshape itself and a push, below.

## Results inside Onshape (2026-11-21, Chrome 157)

The same stack, framed by cad.onshape.com itself instead of the stand-in.

- Dev app: `Carbon V2 Local Dev`, the Carbon company's Integrated cloud app (company settings → Developer → OAuth applications; the deprecated dev portal lists only the personal `carbon_local_dev`, which has no extensions). Two extensions added, "Carbon gateway (local)" for the Part Studio and Assembly contexts, a blue Carbon mark as the icon (so it cannot be mistaken for the red local or the black production icons), action URL `http://localhost:4000/onshape/panel?documentId={$documentId}&wv={$workspaceOrVersion}&wvId={$workspaceOrVersionId}&elementId={$elementId}&partNumber={$partNumber}&revision={$revision}&nodeId={$nodeId}&occurrencePath={$occurrencePath}&configuration={$configuration}`.
- The test row's `onshapeCompanyIds` gained the Carbon Onshape company id, so the lookup answered yes for the QA document.
- Chrome first held the iframe's request to `http://localhost:4000` as `pending` and never sent it (the red local extension on :3000 behaved the same): Chrome's Local Network Access permission, which a public https page needs before it may frame a loopback address. It was allowed for cad.onshape.com in Chrome's site settings. Production is unaffected, the gateway is public https there. Onshape also signs an idle tab out, so the Chrome session needed a fresh sign-in.
- The EU fake had to allow `https://cad.onshape.com` as a frame ancestor too (every ancestor is checked); `apps/integrations-gateway/scripts/local-sim.sh` now does.

| Check | Seen |
| --- | --- |
| Extension loads | Onshape framed the gateway page with its own parameters appended: `server=https://cad.onshape.com`, `companyId`, `sessionCompanyId`, `userId`, `clientId`, `locale`, `theme`. ERP log: lookup 200; gateway log: `mode=embed instance=us`. |
| Real panel inside Onshape | The local panel rendered nested in the gateway inside Onshape's right panel: Carbon mark and "Sign in to Carbon". No "Open this panel from Onshape" notice, so `server` reached the nested panel intact. |
| Sign in | The popup opened from the nested frame; ERP log `/onshape/auth` 302 then 200, `/panel/me` 200; the panel showed the company name and Sign out. |
| Status | `/panel/status` and `/panel/releases` 422 "Onshape is not connected for this company": the test row has no tokens. Expected. |
| Close and reopen | Panel came back signed in; the gateway answered from its cache (0.7 ms). |
| Both connected | The EU fake told to claim the same Onshape company: "Which Carbon?" with both options, inside Onshape. Gateway log `mode=choose reason=both`. |
| Explicit choice | Carbon EU → the EU stub panel at nested depth 2, all Onshape parameters present, footer "Showing Carbon EU (fake). Switch to Carbon US (local)". |
| Remembered | Reopen → the choose request and, 5 ms later, `embed instance=eu chosen=true remembered=true`: localStorage works in the storage-partitioned iframe under cad.onshape.com. |
| Switch | "Switch to Carbon US (local)" → the real US panel, still signed in, footer offering the way back. |
| Relay from Onshape | With the EU stub showing, selecting the QA plate in the viewport put a message from origin `http://localhost:4000` in the stub's "Messages received": `selections: [{selectionType: ENTITY, selectionId: JHK, entityType: FACE, …}]`. Onshape accepted the gateway's `applicationInit` and the relay forwards Onshape's messages to the nested panel. |
| Not connected | Test row deleted → "Carbon isn't connected to this Onshape company yet" with the two admin links, inside Onshape. |

Logs kept beside the simulation logs: `gateway-2026-11-21-in-onshape.log`, `eu-2026-11-21-in-onshape.log`.

## Connect and push inside Onshape (2026-11-21, later)

The local Onshape V2 integration was installed from Settings → Integrations on http://localhost:3000 (Install → `/api/integrations/onshape-v2/install` → `/api/integrations/onshape-v2/oauth?code=…` 200; Onshape showed no consent screen because the dev app was already authorised for the account).

| Check | Seen |
| --- | --- |
| Company ids saved at connect | The new `onshape-v2` row holds `onshapeCompanyIds` with the admin's one Onshape company id, written by `storeOnshapePanelCompanyIds` after the grant; no `onshapeCompanyId` left over. |
| Lookup on real data | Reopening the blue icon: lookup 200 (the gateway's negative cache from the deleted test row had expired), `mode=embed instance=us`. |
| Status | `/panel/me`, `/panel/status`, `/panel/releases` all 200; the panel listed QA plate (QA-201) and QA pin (QA-202) as Unlinked, with Parts / Releases / Fields tabs. |
| Push | Push on QA plate → review "1 created" → "Push 1 to Carbon": `plan-part` 200, `push-part` 200; the panel showed "Parts: 1 created", QA plate Created and Linked; item `QA-201` "QA plate" exists in the worktree database. |

So the whole journey runs through the gateway inside Onshape: connect on the instance, route by Onshape company, sign in, status, push.

## Not covered here

- Safari.
- A deployed gateway (staging on Lambda, Cloudflare routing): `apps/integrations-gateway/docs/deploy.md`.
- A real EU instance: EU was a fake speaking the lookup protocol.
- One shared Onshape app with both instances' callbacks: the test used a dev app with one instance.
- An admin who belongs to several Onshape companies (the connect saves every id; covered by unit tests only).

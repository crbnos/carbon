// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Package fakeinstance stands in for a Carbon instance: it answers the
// gateway's lookup route and serves a stub panel page. Used by the tests and
// by `cmd/fakeinstance` for local runs where the real stack is not available.
package fakeinstance

import (
	"encoding/json"
	"fmt"
	"html"
	"net/http"
	"strings"
	"time"

	"github.com/crbnos/carbon/apps/integrations-gateway/internal/lookup"
)

// Answer is what the fake says to every lookup.
type Answer string

const (
	Yes          Answer = "yes"
	No           Answer = "no"
	Error        Answer = "error"
	Timeout      Answer = "timeout"
	Unauthorized Answer = "unauthorized"
)

// Options configure a fake instance.
type Options struct {
	Name   string
	Secret string
	Answer Answer
	// FrameAncestors is the stub panel's CSP, so it can be framed by the
	// gateway inside Onshape like the real panel.
	FrameAncestors string
	// PerCompany overrides Answer for particular Onshape company ids, so one
	// fake can play "connected here", "not here" and "broken" by company.
	PerCompany map[string]Answer
	Now        func() time.Time
}

// ParsePerCompany reads `c1=yes,c2=no,c3=error`.
func ParsePerCompany(spec string) (map[string]Answer, error) {
	out := map[string]Answer{}
	for _, item := range strings.Split(spec, ",") {
		item = strings.TrimSpace(item)
		if item == "" {
			continue
		}
		id, answer, ok := strings.Cut(item, "=")
		if !ok || id == "" {
			return nil, fmt.Errorf("per-company answer %q is not id=answer", item)
		}
		switch Answer(answer) {
		case Yes, No, Error, Timeout, Unauthorized:
			out[id] = Answer(answer)
		default:
			return nil, fmt.Errorf("per-company answer %q: unknown answer %q", item, answer)
		}
	}
	return out, nil
}

// Handler serves the lookup route and the stub panel.
func Handler(opts Options) http.Handler {
	if opts.Now == nil {
		opts.Now = time.Now
	}
	if opts.FrameAncestors == "" {
		opts.FrameAncestors = "http://localhost:4000 https://onshape.com https://*.onshape.com"
	}
	mux := http.NewServeMux()
	mux.HandleFunc("GET "+lookup.Path, func(w http.ResponseWriter, r *http.Request) {
		id := r.URL.Query().Get("onshapeCompanyId")
		answer := opts.Answer
		if v, ok := opts.PerCompany[id]; ok {
			answer = v
		}
		if answer == Timeout {
			select {
			case <-time.After(30 * time.Second):
			case <-r.Context().Done():
			}
			return
		}
		if answer == Unauthorized || !lookup.Verify([]byte(opts.Secret), opts.Now(), r.Header.Get(lookup.HeaderTimestamp), r.Header.Get(lookup.HeaderSignature), r.Method, r.URL.Path, r.URL.RawQuery) {
			http.Error(w, "bad signature", http.StatusUnauthorized)
			return
		}
		if id == "" {
			http.Error(w, "onshapeCompanyId required", http.StatusBadRequest)
			return
		}
		if answer == Error {
			http.Error(w, "database unavailable", http.StatusInternalServerError)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		w.Header().Set("Cache-Control", "no-store")
		json.NewEncoder(w).Encode(map[string]bool{"connected": answer == Yes})
	})
	mux.HandleFunc("GET /onshape/panel", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Security-Policy", "frame-ancestors "+opts.FrameAncestors)
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		var rows strings.Builder
		for name, values := range r.URL.Query() {
			fmt.Fprintf(&rows, "<tr><td>%s</td><td>%s</td></tr>", html.EscapeString(name), html.EscapeString(strings.Join(values, ", ")))
		}
		fmt.Fprintf(w, stubPanel, html.EscapeString(opts.Name), rows.String())
	})
	mux.HandleFunc("GET /onshape/auth", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		fmt.Fprint(w, stubAuth)
	})
	return mux
}

// stubPanel mimics the real panel's contract: it posts `applicationInit` to
// its parent addressed to the Onshape `server`, listens for messages, and can
// open a same-origin popup that posts a token back to it.
const stubPanel = `<!doctype html>
<html><head><meta charset="utf-8"><title>Fake panel</title>
<style>body{font:13px system-ui;margin:1rem;color:#222}table{border-collapse:collapse}td{border:1px solid #ccc;padding:2px 6px}#log{white-space:pre-wrap;background:#f4f4f4;padding:.5rem}</style></head>
<body>
<h2>Fake Carbon panel: %s</h2>
<p>Nested depth: <span id="depth"></span>. Popup: <button id="popup">Sign in</button> <span id="token"></span></p>
<table>%s</table>
<h3>Messages received</h3><div id="log"></div>
<script>
(function(){
  var params = new URLSearchParams(location.search);
  var server = params.get("server");
  var depth = 0; try { var w = window; while (w !== w.parent) { depth++; w = w.parent; } } catch (e) { depth = -1; }
  document.getElementById("depth").textContent = depth;
  if (server && window.parent !== window) {
    window.parent.postMessage({ documentId: params.get("documentId"), workspaceId: params.get("wvId"), elementId: params.get("elementId"), messageName: "applicationInit" }, server);
  }
  var log = document.getElementById("log");
  window.addEventListener("message", function (e) {
    log.textContent += e.origin + " " + JSON.stringify(e.data) + "\n";
    if (e.origin === location.origin && e.data && e.data.type === "fake_token") {
      document.getElementById("token").textContent = "token received: " + e.data.token;
    }
  });
  document.getElementById("popup").addEventListener("click", function () {
    var popup = window.open(location.origin + "/onshape/auth", "fake-auth", "width=400,height=300");
    if (!popup) document.getElementById("token").textContent = "popup blocked";
  });
})();
</script>
</body></html>`

const stubAuth = `<!doctype html>
<html><head><meta charset="utf-8"><title>Fake auth</title></head>
<body style="font:13px system-ui;margin:1rem">
<p id="s">Posting a token to the panel…</p>
<script>
(function(){
  var opener = window.opener; var ok = false;
  try { if (opener && !opener.closed) { opener.postMessage({ type: "fake_token", token: "t-" + Date.now() }, window.location.origin); ok = true; } } catch (e) {}
  document.getElementById("s").textContent = ok ? "Delivered; closing." : "No opener.";
  if (ok) window.close();
})();
</script>
</body></html>`

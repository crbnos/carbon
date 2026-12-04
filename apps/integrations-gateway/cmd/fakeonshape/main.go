// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Command fakeonshape serves a page that frames the gateway the way Onshape's
// right panel does, so the relay can be tested in a browser without an
// Onshape sign-in. It stands in for Onshape's client only: it loads the
// extension URL with Onshape's parameters, waits for `applicationInit` from
// the extension and answers with a SELECTION message, as Onshape does.
//
//	go run ./cmd/fakeonshape -addr :4200 -gateway http://localhost:4000
//
// The gateway must list this origin in GATEWAY_EXTRA_FRAME_ANCESTORS, and the
// instance's panel must list it (with the gateway) in its frame-ancestors,
// because every ancestor is checked.
package main

import (
	"flag"
	"fmt"
	"html"
	"log"
	"net/http"
	"net/url"
	"strings"
	"time"
)

func main() {
	addr := flag.String("addr", ":4200", "listen address")
	gateway := flag.String("gateway", "http://localhost:4000", "the gateway's origin")
	origin := flag.String("origin", "", "this page's origin as the browser sees it (default http://localhost<addr>)")
	flag.Parse()
	self := *origin
	if self == "" {
		self = "http://localhost" + strings.TrimPrefix(*addr, "0.0.0.0")
	}
	gw := strings.TrimRight(*gateway, "/")

	http.HandleFunc("GET /{$}", func(w http.ResponseWriter, r *http.Request) {
		q := r.URL.Query()
		get := func(name, def string) string {
			if v := q.Get(name); v != "" {
				return v
			}
			return def
		}
		params := url.Values{}
		params.Set("documentId", get("documentId", "fakedoc0000000000000001"))
		params.Set("wv", "w")
		params.Set("wvId", get("wvId", "fakews00000000000000001"))
		params.Set("elementId", get("elementId", "fakeel000000000000000001"))
		params.Set("partNumber", "{$partNumber}")
		params.Set("revision", "{$revision}")
		params.Set("nodeId", "{$nodeId}")
		params.Set("occurrencePath", "{$occurrencePath}")
		params.Set("configuration", "{$configuration}")
		params.Set("server", self)
		params.Set("userId", get("userId", "fakeuser000000000000001"))
		if company := get("companyId", "c1"); company != "none" {
			params.Set("companyId", company)
		}
		params.Set("locale", "en")
		params.Set("clientId", "FAKECLIENT")
		params.Set("theme", get("theme", "light"))
		src := gw + "/onshape/panel?" + params.Encode()
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		fmt.Fprintf(w, page, html.EscapeString(src), html.EscapeString(gw), html.EscapeString(src))
	})
	log.Printf("fake Onshape at %s framing %s", self, gw)
	srv := &http.Server{Addr: *addr, ReadHeaderTimeout: 5 * time.Second}
	log.Fatal(srv.ListenAndServe())
}

const page = `<!doctype html>
<html><head><meta charset="utf-8"><title>Fake Onshape</title>
<style>
body{margin:0;font:13px system-ui;display:grid;grid-template-columns:1fr 420px;height:100vh}
.doc{background:#e9ecef;padding:1rem;overflow:auto}
.panel{border-left:1px solid #bbb;display:flex;flex-direction:column}
iframe{flex:1;border:0;width:100%%}
#log{white-space:pre-wrap;background:#fff;padding:.5rem;border:1px solid #ccc;max-height:40vh;overflow:auto}
code{word-break:break-all}
</style></head>
<body>
<div class="doc">
<h2>Fake Onshape document</h2>
<p>Stands in for cad.onshape.com. The right panel frames the gateway at <code>%s</code>.</p>
<p><button id="sel">Send SELECTION to the extension</button> <button id="init">Send applicationInit reply</button></p>
<h3>Messages from the extension (origin %s)</h3>
<div id="log"></div>
<p>Query: companyId=c1 (default), companyId=none to send no company, theme=dark.</p>
</div>
<div class="panel"><iframe id="ext" src="%s" allow="clipboard-write"></iframe></div>
<script>
(function(){
  var ext = document.getElementById("ext");
  var gateway = new URL(ext.getAttribute("src")).origin;
  var log = document.getElementById("log");
  function line(s){ log.textContent += new Date().toISOString().slice(11,23) + " " + s + "\n"; }
  function send(msg){ ext.contentWindow.postMessage(msg, gateway); line("-> " + JSON.stringify(msg)); }
  window.addEventListener("message", function (e) {
    if (e.source !== ext.contentWindow) { line("ignored message from " + e.origin); return; }
    line("<- " + e.origin + " " + JSON.stringify(e.data));
    if (e.origin === gateway && e.data && e.data.messageName === "applicationInit") {
      window.__gotInit = (window.__gotInit || 0) + 1;
      send({ messageName: "applicationInit", result: "ok", documentId: e.data.documentId });
      send({ messageName: "SELECTION", selection: [{ partId: "JHD", elementId: e.data.elementId }] });
    }
  });
  document.getElementById("sel").onclick = function(){ send({ messageName: "SELECTION", selection: [] }); };
  document.getElementById("init").onclick = function(){ send({ messageName: "applicationInit", result: "ok" }); };
})();
</script>
</body></html>`

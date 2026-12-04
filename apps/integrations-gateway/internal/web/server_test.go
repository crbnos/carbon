// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

package web

import (
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/crbnos/carbon/apps/integrations-gateway/internal/config"
	"github.com/crbnos/carbon/apps/integrations-gateway/internal/fakeinstance"
	"github.com/crbnos/carbon/apps/integrations-gateway/internal/lookup"
)

type harness struct {
	t       *testing.T
	gateway *httptest.Server
	us, eu  *httptest.Server
}

func newHarness(t *testing.T, us, eu fakeinstance.Answer) *harness {
	t.Helper()
	usSrv := httptest.NewServer(fakeinstance.Handler(fakeinstance.Options{Name: "us", Secret: "s-us", Answer: us}))
	euSrv := httptest.NewServer(fakeinstance.Handler(fakeinstance.Options{Name: "eu", Secret: "s-eu", Answer: eu}))
	cfg := config.Config{
		Instances: []config.Instance{
			{ID: "us", Label: "Carbon US", BaseURL: usSrv.URL, LookupSecret: "s-us"},
			{ID: "eu", Label: "Carbon EU", BaseURL: euSrv.URL, LookupSecret: "s-eu"},
		},
		LookupTimeout:       300 * time.Millisecond,
		CacheTTL:            time.Minute,
		NegativeCacheTTL:    time.Minute,
		ExtraFrameAncestors: []string{"https://gov.example.com"},
	}
	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	srv, err := New(cfg, lookup.NewResolver(cfg, lookup.NewClient(), logger), logger)
	if err != nil {
		t.Fatal(err)
	}
	gw := httptest.NewServer(srv.Handler())
	t.Cleanup(func() { gw.Close(); usSrv.Close(); euSrv.Close() })
	return &harness{t: t, gateway: gw, us: usSrv, eu: euSrv}
}

const onshapeQuery = "documentId=d1&wv=w&wvId=w1&elementId=e1&partNumber=%7B%24partNumber%7D&server=https%3A%2F%2Fcad.onshape.com&userId=u1&companyId=c1&theme=dark"

func (h *harness) get(path string) (*http.Response, string) {
	h.t.Helper()
	client := &http.Client{CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	res, err := client.Get(h.gateway.URL + path)
	if err != nil {
		h.t.Fatal(err)
	}
	body, _ := io.ReadAll(res.Body)
	res.Body.Close()
	return res, string(body)
}

// relayConfig extracts the data-config JSON from a page.
func relayConfigOf(t *testing.T, body string) map[string]any {
	t.Helper()
	i := strings.Index(body, `data-config="`)
	if i < 0 {
		t.Fatalf("no data-config in body:\n%s", body)
	}
	rest := body[i+len(`data-config="`):]
	raw := rest[:strings.IndexByte(rest, '"')]
	var out map[string]any
	if err := json.Unmarshal([]byte(htmlUnescape(raw)), &out); err != nil {
		t.Fatalf("data-config is not JSON: %v\n%s", err, raw)
	}
	return out
}

func htmlUnescape(s string) string {
	r := strings.NewReplacer("&#34;", `"`, "&quot;", `"`, "&amp;", "&", "&#39;", "'", "&lt;", "<", "&gt;", ">", "&#43;", "+")
	return r.Replace(s)
}

func TestStartPageOffersBothInstances(t *testing.T) {
	h := newHarness(t, fakeinstance.No, fakeinstance.No)
	res, body := h.get("/")
	if res.StatusCode != 200 {
		t.Fatalf("status %d", res.StatusCode)
	}
	for _, want := range []string{"Carbon US", "Carbon EU", h.us.URL + "/x/settings/integrations", h.eu.URL + "/x/settings/integrations", `data-theme="light"`} {
		if !strings.Contains(body, want) {
			t.Errorf("start page lacks %q", want)
		}
	}
	csp := res.Header.Get("Content-Security-Policy")
	if !strings.Contains(csp, "frame-ancestors https://onshape.com https://*.onshape.com https://gov.example.com") || strings.Contains(csp, "frame-src") {
		t.Errorf("start page CSP = %q", csp)
	}
}

func TestPanelEmbedsTheOneConnectedInstance(t *testing.T) {
	h := newHarness(t, fakeinstance.No, fakeinstance.Yes)
	res, body := h.get("/onshape/panel?" + onshapeQuery)
	if res.StatusCode != 200 {
		t.Fatalf("status %d\n%s", res.StatusCode, body)
	}
	wantSrc := `src="` + h.eu.URL + "/onshape/panel?" + strings.ReplaceAll(onshapeQuery, "&", "&amp;") + `"`
	if !strings.Contains(body, wantSrc) {
		t.Errorf("iframe src missing or wrong\nwant %s\nbody %s", wantSrc, body)
	}
	if strings.Contains(body, "Switch to") {
		t.Error("a unique match must not show a switch link")
	}
	if !strings.Contains(body, `data-theme="dark"`) {
		t.Error("theme not applied")
	}
	cfg := relayConfigOf(t, body)
	if cfg["mode"] != "embed" || cfg["server"] != "https://cad.onshape.com" || cfg["instanceId"] != "eu" || cfg["instanceOrigin"] != h.eu.URL || cfg["companyId"] != "c1" {
		t.Errorf("relay config = %v", cfg)
	}
	init := cfg["init"].(map[string]any)
	if init["documentId"] != "d1" || init["workspaceId"] != "w1" || init["elementId"] != "e1" {
		t.Errorf("init = %v", init)
	}
	csp := res.Header.Get("Content-Security-Policy")
	if !strings.Contains(csp, "frame-src "+h.us.URL+" "+h.eu.URL) || !strings.Contains(csp, "frame-ancestors https://onshape.com https://*.onshape.com") || !strings.Contains(csp, "script-src 'self'") {
		t.Errorf("panel CSP = %q", csp)
	}
	if res.Header.Get("Cache-Control") != "no-store" {
		t.Errorf("Cache-Control = %q", res.Header.Get("Cache-Control"))
	}
}

func TestPanelOffersChoiceWhenBothConnected(t *testing.T) {
	h := newHarness(t, fakeinstance.Yes, fakeinstance.Yes)
	res, body := h.get("/onshape/panel?" + onshapeQuery)
	if res.StatusCode != 200 || !strings.Contains(body, "Which Carbon?") {
		t.Fatalf("status %d\n%s", res.StatusCode, body)
	}
	for _, id := range []string{"us", "eu"} {
		want := `href="/onshape/panel?` + strings.ReplaceAll(onshapeQuery, "&", "&amp;") + `&amp;instance=` + id + `"`
		if !strings.Contains(body, want) {
			t.Errorf("choice link for %s missing: want %s", id, want)
		}
	}
	cfg := relayConfigOf(t, body)
	if cfg["mode"] != "choose" || cfg["reason"] != "both" || cfg["companyId"] != "c1" {
		t.Errorf("relay config = %v", cfg)
	}
	if strings.Contains(body, "<iframe") {
		t.Error("choice page must not embed a panel")
	}
}

func TestPanelExplicitChoiceEmbedsAndOffersSwitch(t *testing.T) {
	h := newHarness(t, fakeinstance.Yes, fakeinstance.Yes)
	res, body := h.get("/onshape/panel?" + onshapeQuery + "&instance=us&remembered=1")
	if res.StatusCode != 200 {
		t.Fatalf("status %d\n%s", res.StatusCode, body)
	}
	// The gateway's own parameters never reach the panel.
	wantSrc := `src="` + h.us.URL + "/onshape/panel?" + strings.ReplaceAll(onshapeQuery, "&", "&amp;") + `"`
	if !strings.Contains(body, wantSrc) {
		t.Errorf("iframe src wrong\nwant %s\nbody %s", wantSrc, body)
	}
	if !strings.Contains(body, "Switch to Carbon EU") || strings.Contains(body, "Switch to Carbon US") {
		t.Errorf("switch links wrong:\n%s", body)
	}
	cfg := relayConfigOf(t, body)
	if cfg["chosen"] != true || cfg["instanceId"] != "us" {
		t.Errorf("relay config = %v", cfg)
	}
}

func TestPanelUnknownInstanceIs400(t *testing.T) {
	h := newHarness(t, fakeinstance.Yes, fakeinstance.No)
	res, body := h.get("/onshape/panel?" + onshapeQuery + "&instance=mars")
	if res.StatusCode != 400 || !strings.Contains(body, "Unknown Carbon") {
		t.Fatalf("status %d\n%s", res.StatusCode, body)
	}
	// Set before the status is written; a header set after WriteHeader is lost.
	if ct := res.Header.Get("Content-Type"); ct != "text/html; charset=utf-8" {
		t.Errorf("Content-Type = %q", ct)
	}
}

func TestPanelOneYesOneFailureEmbedsWithSwitch(t *testing.T) {
	h := newHarness(t, fakeinstance.Yes, fakeinstance.Error)
	res, body := h.get("/onshape/panel?" + onshapeQuery)
	if res.StatusCode != 200 || !strings.Contains(body, `src="`+h.us.URL+"/onshape/panel?") {
		t.Fatalf("status %d\n%s", res.StatusCode, body)
	}
	// The failed instance may hold a connection too, so the way there is offered.
	if !strings.Contains(body, "Switch to Carbon EU") {
		t.Errorf("switch link to the failed instance missing:\n%s", body)
	}
	if cfg := relayConfigOf(t, body); cfg["chosen"] == true {
		t.Errorf("a lookup match is not a user choice: %v", cfg)
	}
}

func TestStaticServesFilesNotDirectories(t *testing.T) {
	h := newHarness(t, fakeinstance.Yes, fakeinstance.No)
	if res, _ := h.get("/static/relay.js"); res.StatusCode != 200 {
		t.Errorf("relay.js status %d", res.StatusCode)
	}
	if res, _ := h.get("/static/"); res.StatusCode != 404 {
		t.Errorf("directory listing status %d, want 404", res.StatusCode)
	}
}

func TestPanelNotConnectedOffersAdminFlow(t *testing.T) {
	h := newHarness(t, fakeinstance.No, fakeinstance.No)
	res, body := h.get("/onshape/panel?" + onshapeQuery)
	if res.StatusCode != 200 || !strings.Contains(body, "isn't connected to this Onshape company yet") {
		t.Fatalf("status %d\n%s", res.StatusCode, body)
	}
	if !strings.Contains(body, h.us.URL+"/x/settings/integrations") || !strings.Contains(body, h.eu.URL+"/x/settings/integrations") {
		t.Error("admin links missing")
	}
	if cfg := relayConfigOf(t, body); cfg["reason"] != "not-connected" {
		t.Errorf("relay config = %v", cfg)
	}
}

func TestPanelLookupFailureShowsChoiceNotError(t *testing.T) {
	h := newHarness(t, fakeinstance.Error, fakeinstance.No)
	res, body := h.get("/onshape/panel?" + onshapeQuery)
	if res.StatusCode != 200 || !strings.Contains(body, "Choose your Carbon") {
		t.Fatalf("status %d\n%s", res.StatusCode, body)
	}
	if cfg := relayConfigOf(t, body); cfg["reason"] != "lookup-failed" {
		t.Errorf("relay config = %v", cfg)
	}
	// Health reports the failure apart from the gateway's own errors.
	_, health := h.get("/healthz")
	var h2 map[string]any
	json.Unmarshal([]byte(health), &h2)
	if h2["lookupFailures"].(map[string]any)["us"].(float64) != 1 {
		t.Errorf("healthz = %s", health)
	}
}

func TestPanelFailureWithOneYesStillEmbeds(t *testing.T) {
	h := newHarness(t, fakeinstance.Timeout, fakeinstance.Yes)
	res, body := h.get("/onshape/panel?" + onshapeQuery)
	if res.StatusCode != 200 || !strings.Contains(body, `src="`+h.eu.URL) {
		t.Fatalf("status %d\n%s", res.StatusCode, body)
	}
}

func TestPanelWithoutCompanyOffersChoice(t *testing.T) {
	h := newHarness(t, fakeinstance.Yes, fakeinstance.Yes)
	q := strings.ReplaceAll(onshapeQuery, "companyId=c1", "companyId=%7B%24companyId%7D")
	res, body := h.get("/onshape/panel?" + q)
	if res.StatusCode != 200 || !strings.Contains(body, "Onshape didn't say which company") {
		t.Fatalf("status %d\n%s", res.StatusCode, body)
	}
	cfg := relayConfigOf(t, body)
	if cfg["reason"] != "no-company" || cfg["companyId"] != nil {
		t.Errorf("relay config = %v", cfg)
	}
}

func TestPanelOutsideOnshapeStillEmbeds(t *testing.T) {
	h := newHarness(t, fakeinstance.Yes, fakeinstance.No)
	q := url.Values{"companyId": {"c1"}, "server": {"https://evil.example"}}.Encode()
	_, body := h.get("/onshape/panel?" + q)
	cfg := relayConfigOf(t, body)
	if _, has := cfg["server"]; has {
		t.Errorf("a non-Onshape server must not reach the relay: %v", cfg)
	}
	if !strings.Contains(body, `src="`+h.us.URL+"/onshape/panel?"+strings.ReplaceAll(q, "&", "&amp;")) {
		t.Errorf("panel should still be embedded (it refuses by itself):\n%s", body)
	}
}

func TestPanelTrustsExtraAncestorAsServer(t *testing.T) {
	h := newHarness(t, fakeinstance.Yes, fakeinstance.No)
	q := url.Values{"companyId": {"c1"}, "server": {"https://gov.example.com"}}.Encode()
	_, body := h.get("/onshape/panel?" + q)
	if cfg := relayConfigOf(t, body); cfg["server"] != "https://gov.example.com" {
		t.Errorf("an extra frame ancestor must be accepted as server: %v", cfg)
	}
}

func TestStaticAndHealth(t *testing.T) {
	h := newHarness(t, fakeinstance.No, fakeinstance.No)
	for _, path := range []string{"/static/relay.js", "/static/gateway.css"} {
		res, body := h.get(path)
		if res.StatusCode != 200 || len(body) == 0 {
			t.Errorf("%s: status %d, %d bytes", path, res.StatusCode, len(body))
		}
	}
	res, body := h.get("/healthz")
	if res.StatusCode != 200 || !strings.Contains(body, `"ok":true`) {
		t.Errorf("healthz: %d %s", res.StatusCode, body)
	}
	if res, _ := h.get("/nope"); res.StatusCode != 404 {
		t.Errorf("unknown path: %d", res.StatusCode)
	}
}

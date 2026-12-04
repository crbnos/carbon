// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

package onshape

import (
	"net/url"
	"testing"
)

func TestParse(t *testing.T) {
	q, _ := url.ParseQuery("documentId=d1&wv=w&wvId=w1&elementId=e1&partNumber={$partNumber}&companyId=c1&userId=u1&server=https://cad.onshape.com&theme=DARK")
	ctx := Parse(q)
	want := Context{DocumentID: "d1", WV: "w", WVID: "w1", ElementID: "e1", CompanyID: "c1", UserID: "u1", Server: "https://cad.onshape.com", Theme: "dark"}
	if ctx != want {
		t.Fatalf("Parse = %+v, want %+v", ctx, want)
	}
}

func TestParseRejectsBadValues(t *testing.T) {
	q, _ := url.ParseQuery("wv=x&companyId=%7B%24companyId%7D&server=https://evil.example.com&theme=blue")
	ctx := Parse(q)
	if ctx.WV != "" || ctx.CompanyID != "" || ctx.Server != "" || ctx.Theme != "light" {
		t.Fatalf("Parse = %+v", ctx)
	}
}

func TestParseTrustedServer(t *testing.T) {
	q, _ := url.ParseQuery("server=http://localhost:4200")
	if got := Parse(q).Server; got != "" {
		t.Fatalf("untrusted server accepted: %q", got)
	}
	if got := Parse(q, "https://gov.example.com", "http://localhost:4200").Server; got != "http://localhost:4200" {
		t.Fatalf("trusted server rejected: %q", got)
	}
}

func TestIsServerOrigin(t *testing.T) {
	for _, ok := range []string{"https://cad.onshape.com", "https://Acme.onshape.com", "https://staging.dev.onshape.com"} {
		if !IsServerOrigin(ok) {
			t.Errorf("%q rejected", ok)
		}
	}
	for _, bad := range []string{"http://cad.onshape.com", "https://onshape.com.evil.example", "https://cad.onshape.com/path", "https://notonshape.com", ""} {
		if IsServerOrigin(bad) {
			t.Errorf("%q accepted", bad)
		}
	}
}

func TestForwardedQuery(t *testing.T) {
	in := "documentId=d1&instance=eu&wv=w&remembered=1&partNumber=%7B%24partNumber%7D&future=yes"
	got := ForwardedQuery(in)
	want := "documentId=d1&wv=w&partNumber=%7B%24partNumber%7D&future=yes"
	if got != want {
		t.Fatalf("ForwardedQuery = %q, want %q", got, want)
	}
	if ForwardedQuery("") != "" {
		t.Fatal("empty query should stay empty")
	}
}

func TestWithInstance(t *testing.T) {
	if got := WithInstance("a=1&instance=us", "eu"); got != "a=1&instance=eu" {
		t.Fatalf("WithInstance = %q", got)
	}
	if got := WithInstance("", "us"); got != "instance=us" {
		t.Fatalf("WithInstance empty = %q", got)
	}
}

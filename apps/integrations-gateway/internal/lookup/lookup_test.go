// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

package lookup

import (
	"context"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/crbnos/carbon/apps/integrations-gateway/internal/config"
)

// The vector shared with the instance side's gateway-signature.test.ts in
// crbnos/carbon. Cross-checked with
// `printf '1700000000\nGET\n/api/integrations/onshape-v2/lookup\nonshapeCompanyId=abc123' | openssl dgst -sha256 -hmac test-secret`.
func TestSignVector(t *testing.T) {
	got := Sign([]byte("test-secret"), "1700000000", "GET", Path, "onshapeCompanyId=abc123")
	const want = "v1=4a45f8164242c4b84bd124c2163de62148580c92064a2350540144afccb3fe8d"
	if got != want {
		t.Fatalf("Sign = %q, want %q", got, want)
	}
	if !strings.HasPrefix(Canonical("1", "GET", Path, "q=1"), "1\nGET\n"+Path+"\nq=1") {
		t.Fatal("canonical string changed")
	}
}

func TestVerify(t *testing.T) {
	secret := []byte("s")
	now := time.Unix(1_700_000_000, 0)
	ts := "1700000000"
	sig := Sign(secret, ts, "GET", Path, "onshapeCompanyId=x")
	if !Verify(secret, now, ts, sig, "GET", Path, "onshapeCompanyId=x") {
		t.Fatal("valid signature rejected")
	}
	if Verify(secret, now, ts, sig, "GET", Path, "onshapeCompanyId=y") {
		t.Fatal("different query accepted")
	}
	if Verify([]byte("other"), now, ts, sig, "GET", Path, "onshapeCompanyId=x") {
		t.Fatal("different secret accepted")
	}
	if Verify(secret, now.Add(MaxSkew+time.Second), ts, sig, "GET", Path, "onshapeCompanyId=x") {
		t.Fatal("stale timestamp accepted")
	}
	if Verify(secret, now, "notanumber", sig, "GET", Path, "onshapeCompanyId=x") {
		t.Fatal("bad timestamp accepted")
	}
}

// fakeInstance answers the lookup route like the instance side does.
func fakeInstance(t *testing.T, secret string, answer func(companyID string) (int, string), calls *atomic.Int64) *httptest.Server {
	t.Helper()
	return httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if calls != nil {
			calls.Add(1)
		}
		if r.URL.Path != Path {
			http.NotFound(w, r)
			return
		}
		if !Verify([]byte(secret), time.Now(), r.Header.Get(HeaderTimestamp), r.Header.Get(HeaderSignature), r.Method, r.URL.Path, r.URL.RawQuery) {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		status, body := answer(r.URL.Query().Get("onshapeCompanyId"))
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(status)
		io.WriteString(w, body)
	}))
}

func yes(string) (int, string)  { return 200, `{"connected":true}` }
func no(string) (int, string)   { return 200, `{"connected":false}` }
func boom(string) (int, string) { return 500, `oops` }
func junk(string) (int, string) { return 200, `{"nope":1}` }

func newResolver(t *testing.T, insts ...config.Instance) *Resolver {
	t.Helper()
	cfg := config.Config{Instances: insts, LookupTimeout: 500 * time.Millisecond, CacheTTL: time.Minute, NegativeCacheTTL: time.Minute}
	return NewResolver(cfg, NewClient(), slog.New(slog.NewTextHandler(io.Discard, nil)))
}

func TestClientLookup(t *testing.T) {
	srv := fakeInstance(t, "sec", yes, nil)
	defer srv.Close()
	inst := config.Instance{ID: "us", BaseURL: srv.URL, LookupSecret: "sec"}
	ok, err := NewClient().Lookup(context.Background(), inst, "c 1/é")
	if err != nil || !ok {
		t.Fatalf("Lookup = %v, %v", ok, err)
	}
	wrong := config.Instance{ID: "us", BaseURL: srv.URL, LookupSecret: "other"}
	if _, err := NewClient().Lookup(context.Background(), wrong, "c1"); err != ErrRejected {
		t.Fatalf("wrong secret: err = %v, want ErrRejected", err)
	}
}

func TestClientLookupErrors(t *testing.T) {
	for name, answer := range map[string]func(string) (int, string){"500": boom, "junk": junk} {
		srv := fakeInstance(t, "sec", answer, nil)
		inst := config.Instance{ID: "us", BaseURL: srv.URL, LookupSecret: "sec"}
		if _, err := NewClient().Lookup(context.Background(), inst, "c1"); err == nil {
			t.Errorf("%s: expected an error", name)
		}
		srv.Close()
	}
}

func TestResolveOneYes(t *testing.T) {
	us := fakeInstance(t, "a", yes, nil)
	eu := fakeInstance(t, "b", no, nil)
	defer us.Close()
	defer eu.Close()
	r := newResolver(t,
		config.Instance{ID: "us", BaseURL: us.URL, LookupSecret: "a"},
		config.Instance{ID: "eu", BaseURL: eu.URL, LookupSecret: "b"})
	res := r.Resolve(context.Background(), "c1")
	if got := res.Connected(); len(got) != 1 || got[0].ID != "us" {
		t.Fatalf("Connected = %+v", got)
	}
	if len(res.Failed()) != 0 {
		t.Fatalf("Failed = %+v", res.Failed())
	}
}

func TestResolveBothYes(t *testing.T) {
	us := fakeInstance(t, "a", yes, nil)
	eu := fakeInstance(t, "b", yes, nil)
	defer us.Close()
	defer eu.Close()
	r := newResolver(t,
		config.Instance{ID: "us", BaseURL: us.URL, LookupSecret: "a"},
		config.Instance{ID: "eu", BaseURL: eu.URL, LookupSecret: "b"})
	if got := r.Resolve(context.Background(), "c1").Connected(); len(got) != 2 {
		t.Fatalf("Connected = %+v", got)
	}
}

func TestResolveFailureCountsAsNo(t *testing.T) {
	us := fakeInstance(t, "a", boom, nil)
	eu := fakeInstance(t, "b", yes, nil)
	defer us.Close()
	defer eu.Close()
	r := newResolver(t,
		config.Instance{ID: "us", BaseURL: us.URL, LookupSecret: "a"},
		config.Instance{ID: "eu", BaseURL: eu.URL, LookupSecret: "b"})
	res := r.Resolve(context.Background(), "c1")
	if got := res.Connected(); len(got) != 1 || got[0].ID != "eu" {
		t.Fatalf("Connected = %+v", got)
	}
	if got := res.Failed(); len(got) != 1 || got[0].ID != "us" {
		t.Fatalf("Failed = %+v", got)
	}
	if r.Failures()["us"] != 1 || r.Failures()["eu"] != 0 {
		t.Fatalf("Failures = %v", r.Failures())
	}
}

func TestResolveTimeout(t *testing.T) {
	slow := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		select {
		case <-time.After(2 * time.Second):
		case <-r.Context().Done():
		}
	}))
	defer slow.Close()
	r := newResolver(t, config.Instance{ID: "us", BaseURL: slow.URL, LookupSecret: "a"})
	start := time.Now()
	res := r.Resolve(context.Background(), "c1")
	if time.Since(start) > 1500*time.Millisecond {
		t.Fatal("resolve did not honour the lookup timeout")
	}
	if len(res.Failed()) != 1 {
		t.Fatalf("Failed = %+v", res.Failed())
	}
}

func TestResolveCaches(t *testing.T) {
	var calls atomic.Int64
	us := fakeInstance(t, "a", yes, &calls)
	defer us.Close()
	r := newResolver(t, config.Instance{ID: "us", BaseURL: us.URL, LookupSecret: "a"})
	r.Resolve(context.Background(), "c1")
	res := r.Resolve(context.Background(), "c1")
	if calls.Load() != 1 {
		t.Fatalf("instance called %d times, want 1", calls.Load())
	}
	if !res.Answers[0].Cached || !res.Answers[0].Connected {
		t.Fatalf("second answer = %+v", res.Answers[0])
	}
	r.Resolve(context.Background(), "c2")
	if calls.Load() != 2 {
		t.Fatal("a different company must not hit the cache")
	}
}

func TestResolveDoesNotCacheFailures(t *testing.T) {
	var calls atomic.Int64
	us := fakeInstance(t, "a", boom, &calls)
	defer us.Close()
	r := newResolver(t, config.Instance{ID: "us", BaseURL: us.URL, LookupSecret: "a"})
	r.Resolve(context.Background(), "c1")
	r.Resolve(context.Background(), "c1")
	if calls.Load() != 2 {
		t.Fatalf("instance called %d times, want 2", calls.Load())
	}
}

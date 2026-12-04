// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Command fakeinstance runs a stand-in Carbon instance for local gateway
// runs: it answers lookups (yes, no, error, timeout or unauthorized) and
// serves a stub panel that behaves like the real one towards its parent.
//
//	go run ./cmd/fakeinstance -addr :4100 -name "Carbon EU (fake)" -secret dev-eu -answer no
package main

import (
	"flag"
	"log"
	"net/http"
	"time"

	"github.com/crbnos/carbon/apps/integrations-gateway/internal/fakeinstance"
)

func main() {
	addr := flag.String("addr", ":4100", "listen address")
	name := flag.String("name", "fake", "name shown on the stub panel")
	secret := flag.String("secret", "", "the gateway's lookup secret for this instance")
	answer := flag.String("answer", "no", "lookup answer: yes, no, error, timeout or unauthorized")
	ancestors := flag.String("frame-ancestors", "", "CSP frame-ancestors of the stub panel (default: the local gateway and Onshape)")
	perCompany := flag.String("per-company", "", "answers for particular Onshape company ids, `c1=yes,c2=error`")
	flag.Parse()
	if *secret == "" {
		log.Fatal("-secret is required")
	}
	overrides, err := fakeinstance.ParsePerCompany(*perCompany)
	if err != nil {
		log.Fatal(err)
	}
	handler := fakeinstance.Handler(fakeinstance.Options{
		Name:           *name,
		Secret:         *secret,
		Answer:         fakeinstance.Answer(*answer),
		FrameAncestors: *ancestors,
		PerCompany:     overrides,
	})
	log.Printf("fake instance %q listening on %s, answering %s", *name, *addr, *answer)
	srv := &http.Server{Addr: *addr, Handler: handler, ReadHeaderTimeout: 5 * time.Second}
	log.Fatal(srv.ListenAndServe())
}

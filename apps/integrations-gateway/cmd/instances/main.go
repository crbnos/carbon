// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Command instances prints the instance list the gateway routes to, so docs
// and deployment checks are generated from code rather than typed.
//
//	go run ./cmd/instances            # JSON
//	go run ./cmd/instances -markdown  # a table for the README
package main

import (
	"encoding/json"
	"flag"
	"fmt"
	"os"

	"github.com/crbnos/carbon/apps/integrations-gateway/internal/instances"
)

func main() {
	markdown := flag.Bool("markdown", false, "print a Markdown table instead of JSON")
	flag.Parse()
	if *markdown {
		fmt.Println("| id | label | host | region | lookup secret env |")
		fmt.Println("| --- | --- | --- | --- | --- |")
		for _, inst := range instances.Production {
			fmt.Printf("| %s | %s | %s | %s | GATEWAY_LOOKUP_SECRET_%s |\n", inst.ID, inst.Label, inst.Host, inst.Region, upper(inst.ID))
		}
		return
	}
	enc := json.NewEncoder(os.Stdout)
	enc.SetIndent("", "  ")
	if err := enc.Encode(instances.Production); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}

func upper(s string) string {
	b := []byte(s)
	for i, c := range b {
		if c >= 'a' && c <= 'z' {
			b[i] = c - 'a' + 'A'
		}
	}
	return string(b)
}

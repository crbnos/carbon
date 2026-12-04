// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Package instances is the single source of the Carbon instances the gateway
// routes to. Documentation and configuration checks are generated from this
// list (`go run ./cmd/instances`); nothing downstream is edited by hand, so
// routing cannot drift from the deployments.
package instances

// Instance is one Carbon deployment the gateway can route a panel to.
type Instance struct {
	// ID is the short name used in URLs (`?instance=us`) and environment
	// variable names (`GATEWAY_LOOKUP_SECRET_US`).
	ID string `json:"id"`
	// Label is what a user sees when asked to choose.
	Label string `json:"label"`
	// Host is the instance's public host.
	Host string `json:"host"`
	// Region is where the instance runs; documentation only.
	Region string `json:"region"`
}

// BaseURL is the https origin of the instance.
func (i Instance) BaseURL() string { return "https://" + i.Host }

// Production lists the instances one public Onshape listing serves. ITAR,
// BYOC and self-hosted deployments are out of scope and not listed.
var Production = []Instance{
	{ID: "us", Label: "Carbon US", Host: "app.carbon.ms", Region: "us-east-1"},
	{ID: "eu", Label: "Carbon EU", Host: "app.eu.carbon.ms", Region: "eu-central-1"},
}

// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Package onshape reads the context Onshape passes to an extension iframe.
// Onshape loads the extension's action URL with the document, element and
// selection placeholders substituted, and appends `server`, `companyId`,
// `userId`, `locale` and `clientId` itself.
package onshape

import (
	"net/url"
	"regexp"
	"strings"
)

// serverPattern matches cad.onshape.com, enterprise `<name>.onshape.com` and
// Onshape's dev stacks. The same rule as the panel's `isOnshapeServerOrigin`.
var serverPattern = regexp.MustCompile(`(?i)^https://([a-z0-9-]+\.)*onshape\.com$`)

// placeholder is what Onshape sends for a parameter with nothing to
// substitute, for example `{$partNumber}` with no part selected.
var placeholder = regexp.MustCompile(`^\{\$[A-Za-z]+\}$`)

// Context is the subset of Onshape's parameters the gateway reads. The
// embedded panel parses the full set itself.
type Context struct {
	DocumentID string
	// WV is `w` workspace, `v` version or `m` microversion.
	WV   string
	WVID string
	// ElementID is the Part Studio or assembly tab.
	ElementID string
	// CompanyID is the Onshape company, appended by Onshape. Empty for a user
	// outside any company.
	CompanyID string
	UserID    string
	// Server is the Onshape origin the page was loaded from, only when it is
	// one; anything else means Onshape did not open the page.
	Server string
	// Theme is "dark" or "light".
	Theme string
}

// Param returns a trimmed parameter, or "" for a missing, empty or
// unsubstituted one.
func Param(values url.Values, name string) string {
	v := strings.TrimSpace(values.Get(name))
	if placeholder.MatchString(v) {
		return ""
	}
	return v
}

// IsServerOrigin reports whether value is an Onshape origin.
func IsServerOrigin(value string) bool { return serverPattern.MatchString(value) }

// Parse reads the context from the query. trustedServers are origins accepted
// as `server` besides onshape.com: the same list that may frame the gateway
// (Onshape Government tenants, a local stand-in for Onshape).
func Parse(values url.Values, trustedServers ...string) Context {
	ctx := Context{
		DocumentID: Param(values, "documentId"),
		WVID:       Param(values, "wvId"),
		ElementID:  Param(values, "elementId"),
		CompanyID:  Param(values, "companyId"),
		UserID:     Param(values, "userId"),
		Theme:      "light",
	}
	switch wv := Param(values, "wv"); wv {
	case "w", "v", "m":
		ctx.WV = wv
	}
	if server := Param(values, "server"); IsServerOrigin(server) {
		ctx.Server = server
	} else {
		for _, trusted := range trustedServers {
			if server == trusted {
				ctx.Server = server
				break
			}
		}
	}
	if strings.EqualFold(Param(values, "theme"), "dark") {
		ctx.Theme = "dark"
	}
	return ctx
}

// gatewayParams are the gateway's own parameters, never passed to the panel.
var gatewayParams = map[string]bool{
	"instance":   true,
	"remembered": true,
}

// ForwardedQuery is the query the embedded panel receives: every parameter
// Onshape sent, in its original order, minus the gateway's own. The panel
// stays free to read parameters the gateway does not know.
func ForwardedQuery(rawQuery string) string {
	if rawQuery == "" {
		return ""
	}
	var parts []string
	for _, part := range strings.Split(rawQuery, "&") {
		if part == "" {
			continue
		}
		name := part
		if i := strings.IndexByte(part, '='); i >= 0 {
			name = part[:i]
		}
		decoded, err := url.QueryUnescape(name)
		if err != nil {
			decoded = name
		}
		if gatewayParams[decoded] {
			continue
		}
		parts = append(parts, part)
	}
	return strings.Join(parts, "&")
}

// WithInstance returns rawQuery with the gateway's `instance` parameter set,
// replacing any existing one.
func WithInstance(rawQuery, instanceID string) string {
	forwarded := ForwardedQuery(rawQuery)
	param := "instance=" + url.QueryEscape(instanceID)
	if forwarded == "" {
		return param
	}
	return forwarded + "&" + param
}

// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Package config reads the gateway's settings from the environment.
package config

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"strings"
	"time"

	"github.com/crbnos/carbon/apps/integrations-gateway/internal/instances"
)

// Instance is a Carbon instance the gateway can route to, with the secret
// that signs lookups to it.
type Instance struct {
	ID           string
	Label        string
	BaseURL      string // origin only, no trailing slash
	LookupSecret string
}

// Origin is the scheme://host[:port] of the instance, as a CSP source.
func (i Instance) Origin() string { return i.BaseURL }

// Config is everything the gateway needs to run.
type Config struct {
	// Addr the HTTP server listens on. `PORT` (set by the Lambda Web Adapter)
	// wins over `GATEWAY_ADDR`; the default is ":4000".
	Addr string
	// Instances in the order they are shown when a user has to choose.
	Instances []Instance
	// DevInstances is true when `GATEWAY_INSTANCES` replaced the production
	// list. Logged loudly at startup; never set in production.
	DevInstances bool
	// LookupTimeout bounds one lookup call to one instance.
	LookupTimeout time.Duration
	// CacheTTL is how long a "connected" answer is reused.
	CacheTTL time.Duration
	// NegativeCacheTTL is how long a "not connected" answer is reused. Short,
	// so a company that just connected is found quickly.
	NegativeCacheTTL time.Duration
	// ExtraFrameAncestors are origins beyond onshape.com allowed to frame the
	// gateway's pages and to act as the Onshape `server` (Onshape Government
	// tenants later; a local stand-in for Onshape in the relay test). Space
	// separated in `GATEWAY_EXTRA_FRAME_ANCESTORS`, normalised.
	ExtraFrameAncestors []string
}

// Getenv is the shape of os.Getenv, so tests can pass a map.
type Getenv func(string) string

// FromEnv builds a Config from environment variables. Every production
// instance needs its lookup secret; a missing one is a startup error, not a
// silent 401 at the first panel open.
func FromEnv(getenv Getenv) (Config, error) {
	cfg := Config{
		Addr:             ":4000",
		LookupTimeout:    3 * time.Second,
		CacheTTL:         10 * time.Minute,
		NegativeCacheTTL: time.Minute,
	}
	if v := getenv("GATEWAY_ADDR"); v != "" {
		cfg.Addr = v
	}
	if v := getenv("PORT"); v != "" {
		cfg.Addr = ":" + strings.TrimPrefix(v, ":")
	}

	var errs []error
	parseDuration := func(name string, into *time.Duration) {
		v := getenv(name)
		if v == "" {
			return
		}
		d, err := time.ParseDuration(v)
		if err != nil || d <= 0 {
			errs = append(errs, fmt.Errorf("%s: %q is not a positive duration", name, v))
			return
		}
		*into = d
	}
	parseDuration("GATEWAY_LOOKUP_TIMEOUT", &cfg.LookupTimeout)
	parseDuration("GATEWAY_CACHE_TTL", &cfg.CacheTTL)
	parseDuration("GATEWAY_NEGATIVE_CACHE_TTL", &cfg.NegativeCacheTTL)

	for _, raw := range strings.Fields(getenv("GATEWAY_EXTRA_FRAME_ANCESTORS")) {
		origin, err := ParseOrigin(raw)
		if err != nil {
			errs = append(errs, fmt.Errorf("GATEWAY_EXTRA_FRAME_ANCESTORS: %w", err))
			continue
		}
		cfg.ExtraFrameAncestors = append(cfg.ExtraFrameAncestors, origin)
	}

	if raw := getenv("GATEWAY_INSTANCES"); raw != "" {
		list, err := parseInstancesJSON(raw)
		if err != nil {
			errs = append(errs, fmt.Errorf("GATEWAY_INSTANCES: %w", err))
		}
		cfg.Instances = list
		cfg.DevInstances = true
	} else {
		for _, p := range instances.Production {
			cfg.Instances = append(cfg.Instances, Instance{ID: p.ID, Label: p.Label, BaseURL: p.BaseURL()})
		}
	}

	seen := map[string]bool{}
	for i := range cfg.Instances {
		inst := &cfg.Instances[i]
		if inst.ID == "" || strings.ToLower(inst.ID) != inst.ID {
			errs = append(errs, fmt.Errorf("instance %q: id must be lower case and non-empty", inst.ID))
		}
		if seen[inst.ID] {
			errs = append(errs, fmt.Errorf("instance %q listed twice", inst.ID))
		}
		seen[inst.ID] = true
		if inst.LookupSecret == "" {
			inst.LookupSecret = getenv("GATEWAY_LOOKUP_SECRET_" + strings.ToUpper(inst.ID))
		}
		if inst.LookupSecret == "" {
			errs = append(errs, fmt.Errorf("instance %q: GATEWAY_LOOKUP_SECRET_%s is not set", inst.ID, strings.ToUpper(inst.ID)))
		}
		origin, err := ParseOrigin(inst.BaseURL)
		if err != nil {
			errs = append(errs, fmt.Errorf("instance %q: %w", inst.ID, err))
		}
		inst.BaseURL = origin
	}
	if len(cfg.Instances) == 0 {
		errs = append(errs, errors.New("no instances configured"))
	}
	return cfg, errors.Join(errs...)
}

// Instance finds an instance by id.
func (c Config) Instance(id string) (Instance, bool) {
	for _, inst := range c.Instances {
		if inst.ID == id {
			return inst, true
		}
	}
	return Instance{}, false
}

// ParseOrigin accepts `scheme://host[:port]` and nothing else, returning it
// normalised (lower-case scheme and host, no trailing slash).
func ParseOrigin(raw string) (string, error) {
	u, err := url.Parse(raw)
	if err != nil {
		return "", fmt.Errorf("%q is not a URL", raw)
	}
	if (u.Scheme != "https" && u.Scheme != "http") || u.Host == "" || u.User != nil ||
		(u.Path != "" && u.Path != "/") || u.RawQuery != "" || u.Fragment != "" || u.Opaque != "" {
		return "", fmt.Errorf("%q is not an origin (expected scheme://host[:port])", raw)
	}
	return strings.ToLower(u.Scheme) + "://" + strings.ToLower(u.Host), nil
}

type instanceJSON struct {
	ID           string `json:"id"`
	Label        string `json:"label"`
	BaseURL      string `json:"baseUrl"`
	LookupSecret string `json:"lookupSecret"`
}

func parseInstancesJSON(raw string) ([]Instance, error) {
	var list []instanceJSON
	if err := json.Unmarshal([]byte(raw), &list); err != nil {
		return nil, err
	}
	out := make([]Instance, 0, len(list))
	for _, item := range list {
		if item.Label == "" {
			item.Label = item.ID
		}
		out = append(out, Instance{ID: item.ID, Label: item.Label, BaseURL: item.BaseURL, LookupSecret: item.LookupSecret})
	}
	return out, nil
}

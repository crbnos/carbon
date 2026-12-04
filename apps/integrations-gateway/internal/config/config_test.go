// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

package config

import (
	"strings"
	"testing"
	"time"
)

func env(m map[string]string) Getenv {
	return func(k string) string { return m[k] }
}

func TestFromEnvProductionDefaults(t *testing.T) {
	cfg, err := FromEnv(env(map[string]string{
		"GATEWAY_LOOKUP_SECRET_US": "s-us",
		"GATEWAY_LOOKUP_SECRET_EU": "s-eu",
	}))
	if err != nil {
		t.Fatal(err)
	}
	if cfg.Addr != ":4000" || cfg.DevInstances || cfg.LookupTimeout != 3*time.Second {
		t.Fatalf("unexpected defaults: %+v", cfg)
	}
	if len(cfg.Instances) != 2 || cfg.Instances[0].BaseURL != "https://app.carbon.ms" || cfg.Instances[1].BaseURL != "https://app.eu.carbon.ms" {
		t.Fatalf("unexpected instances: %+v", cfg.Instances)
	}
	if cfg.Instances[1].LookupSecret != "s-eu" {
		t.Fatalf("secret not read from env: %+v", cfg.Instances[1])
	}
}

func TestFromEnvRefusesMissingSecret(t *testing.T) {
	_, err := FromEnv(env(map[string]string{"GATEWAY_LOOKUP_SECRET_US": "s-us"}))
	if err == nil || !strings.Contains(err.Error(), "GATEWAY_LOOKUP_SECRET_EU") {
		t.Fatalf("expected a missing-secret error, got %v", err)
	}
}

func TestFromEnvDevInstances(t *testing.T) {
	cfg, err := FromEnv(env(map[string]string{
		"PORT":                          "8080",
		"GATEWAY_INSTANCES":             `[{"id":"us","label":"Local","baseUrl":"https://erp.local.dev/"},{"id":"eu","baseUrl":"http://localhost:4100","lookupSecret":"inline"}]`,
		"GATEWAY_LOOKUP_SECRET_US":      "from-env",
		"GATEWAY_CACHE_TTL":             "30s",
		"GATEWAY_EXTRA_FRAME_ANCESTORS": "https://gov.example.com",
	}))
	if err != nil {
		t.Fatal(err)
	}
	if cfg.Addr != ":8080" || !cfg.DevInstances || cfg.CacheTTL != 30*time.Second {
		t.Fatalf("unexpected config: %+v", cfg)
	}
	if cfg.Instances[0].BaseURL != "https://erp.local.dev" || cfg.Instances[0].LookupSecret != "from-env" {
		t.Fatalf("first instance wrong: %+v", cfg.Instances[0])
	}
	if cfg.Instances[1].Label != "eu" || cfg.Instances[1].LookupSecret != "inline" {
		t.Fatalf("second instance wrong: %+v", cfg.Instances[1])
	}
	if len(cfg.ExtraFrameAncestors) != 1 {
		t.Fatalf("extra frame ancestors: %+v", cfg.ExtraFrameAncestors)
	}
}

func TestFromEnvRejectsBadValues(t *testing.T) {
	_, err := FromEnv(env(map[string]string{
		"GATEWAY_INSTANCES":        `[{"id":"US","baseUrl":"https://x.example/path"},{"id":"us","baseUrl":"notaurl"}]`,
		"GATEWAY_LOOKUP_TIMEOUT":   "-1s",
		"GATEWAY_LOOKUP_SECRET_US": "x",
	}))
	if err == nil {
		t.Fatal("expected errors")
	}
	for _, want := range []string{"lower case", "not an origin", "GATEWAY_LOOKUP_TIMEOUT"} {
		if !strings.Contains(err.Error(), want) {
			t.Errorf("error %q lacks %q", err, want)
		}
	}
}

func TestParseOrigin(t *testing.T) {
	good := map[string]string{
		"https://App.Carbon.ms":  "https://app.carbon.ms",
		"http://localhost:4000/": "http://localhost:4000",
	}
	for in, want := range good {
		got, err := ParseOrigin(in)
		if err != nil || got != want {
			t.Errorf("ParseOrigin(%q) = %q, %v; want %q", in, got, err, want)
		}
	}
	for _, bad := range []string{"", "app.carbon.ms", "ftp://x", "https://x/path", "https://x?y=1", "https://u@x", "https://x#f"} {
		if _, err := ParseOrigin(bad); err == nil {
			t.Errorf("ParseOrigin(%q) accepted", bad)
		}
	}
}

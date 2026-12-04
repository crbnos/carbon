// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Package web serves the gateway's three pages: the App Store start page, the
// panel page that embeds an instance's Onshape panel, and a health check.
package web

import (
	"embed"
	"encoding/json"
	"fmt"
	"html/template"
	"io/fs"
	"log/slog"
	"net/http"
	"strings"
	"time"

	"github.com/crbnos/carbon/apps/integrations-gateway/internal/config"
	"github.com/crbnos/carbon/apps/integrations-gateway/internal/lookup"
	"github.com/crbnos/carbon/apps/integrations-gateway/internal/onshape"
)

//go:embed templates/*.html
var templateFS embed.FS

//go:embed static/*
var staticFS embed.FS

// onshapeAncestors are the origins allowed to frame the gateway, the same
// rule as the panel's own `frame-ancestors`.
const onshapeAncestors = "https://onshape.com https://*.onshape.com"

// integrationsPath is where an admin connects Onshape on an instance.
const integrationsPath = "/x/settings/integrations"

// Server holds the pages' dependencies.
type Server struct {
	cfg      config.Config
	resolver *lookup.Resolver
	tmpl     *template.Template
	logger   *slog.Logger
	started  time.Time
	// frameSrc and frameAncestors are computed once from the configuration.
	frameSrc       string
	frameAncestors string
}

// New parses the templates and prepares the CSP values.
func New(cfg config.Config, resolver *lookup.Resolver, logger *slog.Logger) (*Server, error) {
	tmpl, err := template.ParseFS(templateFS, "templates/*.html")
	if err != nil {
		return nil, fmt.Errorf("parse templates: %w", err)
	}
	origins := make([]string, 0, len(cfg.Instances))
	for _, inst := range cfg.Instances {
		origins = append(origins, inst.Origin())
	}
	ancestors := onshapeAncestors
	if len(cfg.ExtraFrameAncestors) > 0 {
		ancestors += " " + strings.Join(cfg.ExtraFrameAncestors, " ")
	}
	return &Server{
		cfg:            cfg,
		resolver:       resolver,
		tmpl:           tmpl,
		logger:         logger,
		started:        time.Now(),
		frameSrc:       strings.Join(origins, " "),
		frameAncestors: ancestors,
	}, nil
}

// Handler is the gateway's HTTP handler.
func (s *Server) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /{$}", s.start)
	mux.HandleFunc("GET /onshape/panel", s.panel)
	mux.HandleFunc("GET /healthz", s.health)
	static, err := fs.Sub(staticFS, "static")
	if err != nil {
		panic(err)
	}
	mux.Handle("GET /static/", http.StripPrefix("/static/", staticHeaders(http.FileServerFS(static))))
	return s.logged(mux)
}

type option struct {
	ID    string
	Label string
	Host  string
	URL   string
}

type pageData struct {
	Title string
	Theme string
	// Options are the instances a user may choose, on the start page and the
	// choice page. On the embed page they are the switch links.
	Options []option
	// Reason the choice page is shown: both, lookup-failed, no-company,
	// not-connected or unknown-instance.
	Reason string
	// Embed page.
	Instance config.Instance
	PanelURL string
	// Config is the relay script's JSON, carried in a data attribute.
	Config string
}

// start is the App Store start page: the US/EU choice, each linking to that
// instance's Settings → Integrations.
func (s *Server) start(w http.ResponseWriter, r *http.Request) {
	ctx := onshape.Parse(r.URL.Query(), s.cfg.ExtraFrameAncestors...)
	data := pageData{Title: "Carbon for Onshape", Theme: ctx.Theme, Options: s.settingsOptions()}
	s.securityHeaders(w, false)
	s.render(w, http.StatusOK, "start.html", data)
}

// panel decides which instance's panel to embed. The Onshape company decides;
// the user chooses only when it cannot.
func (s *Server) panel(w http.ResponseWriter, r *http.Request) {
	query := r.URL.Query()
	ctx := onshape.Parse(query, s.cfg.ExtraFrameAncestors...)
	rawQuery := r.URL.RawQuery
	s.securityHeaders(w, true)

	var result lookup.Result
	chosen := onshape.Param(query, "instance")
	if chosen != "" {
		inst, ok := s.cfg.Instance(chosen)
		if !ok {
			s.renderChoice(w, r, ctx, rawQuery, "unknown-instance", http.StatusBadRequest)
			return
		}
		s.renderEmbed(w, r, ctx, rawQuery, inst, true, false)
		return
	}
	if ctx.CompanyID == "" {
		s.renderChoice(w, r, ctx, rawQuery, "no-company", http.StatusOK)
		return
	}
	result = s.resolver.Resolve(r.Context(), ctx.CompanyID)
	connected := result.Connected()
	switch {
	case len(connected) == 1:
		// A failed lookup may hide a second connection, so offer the switch then.
		s.renderEmbed(w, r, ctx, rawQuery, connected[0], false, len(result.Failed()) > 0)
	case len(connected) > 1:
		s.renderChoice(w, r, ctx, rawQuery, "both", http.StatusOK)
	case len(result.Failed()) > 0:
		s.renderChoice(w, r, ctx, rawQuery, "lookup-failed", http.StatusOK)
	default:
		s.renderChoice(w, r, ctx, rawQuery, "not-connected", http.StatusOK)
	}
}

type relayConfig struct {
	Mode           string `json:"mode"`
	Server         string `json:"server,omitempty"`
	InstanceID     string `json:"instanceId,omitempty"`
	InstanceOrigin string `json:"instanceOrigin,omitempty"`
	CompanyID      string `json:"companyId,omitempty"`
	Chosen         bool   `json:"chosen,omitempty"`
	Reason         string `json:"reason,omitempty"`
	Init           *struct {
		DocumentID  string `json:"documentId"`
		WorkspaceID string `json:"workspaceId"`
		ElementID   string `json:"elementId"`
	} `json:"init,omitempty"`
}

func (s *Server) renderEmbed(w http.ResponseWriter, r *http.Request, ctx onshape.Context, rawQuery string, inst config.Instance, chosen, offerSwitch bool) {
	forwarded := onshape.ForwardedQuery(rawQuery)
	panelURL := inst.BaseURL + "/onshape/panel"
	if forwarded != "" {
		panelURL += "?" + forwarded
	}
	cfg := relayConfig{
		Mode:           "embed",
		Server:         ctx.Server,
		InstanceID:     inst.ID,
		InstanceOrigin: inst.Origin(),
		CompanyID:      ctx.CompanyID,
		Chosen:         chosen,
	}
	cfg.Init = &struct {
		DocumentID  string `json:"documentId"`
		WorkspaceID string `json:"workspaceId"`
		ElementID   string `json:"elementId"`
	}{ctx.DocumentID, ctx.WVID, ctx.ElementID}

	data := pageData{
		Title:    "Carbon for Onshape",
		Theme:    ctx.Theme,
		Instance: inst,
		PanelURL: panelURL,
		Config:   mustJSON(cfg),
	}
	// A switch link appears when the user chose (after a choice page, or a
	// remembered one) and when another instance's lookup failed, since that
	// instance may hold a connection too. A clean unique match offers no switch.
	if chosen || offerSwitch {
		data.Options = s.switchOptions(rawQuery, inst.ID)
	}
	logRequest(r, slog.String("mode", "embed"), slog.String("instance", inst.ID), slog.Bool("chosen", chosen),
		slog.Bool("remembered", onshape.Param(r.URL.Query(), "remembered") == "1"))
	s.render(w, http.StatusOK, "embed.html", data)
}

func (s *Server) renderChoice(w http.ResponseWriter, r *http.Request, ctx onshape.Context, rawQuery, reason string, status int) {
	data := pageData{
		Title:  "Carbon for Onshape",
		Theme:  ctx.Theme,
		Reason: reason,
		Config: mustJSON(relayConfig{Mode: "choose", Reason: reason, CompanyID: ctx.CompanyID}),
	}
	if reason == "not-connected" {
		data.Options = s.settingsOptions()
	} else {
		data.Options = s.switchOptions(rawQuery, "")
	}
	logRequest(r, slog.String("mode", "choose"), slog.String("reason", reason))
	s.render(w, status, "choose.html", data)
}

// settingsOptions links each instance's integrations settings, for an admin.
func (s *Server) settingsOptions() []option {
	out := make([]option, 0, len(s.cfg.Instances))
	for _, inst := range s.cfg.Instances {
		out = append(out, option{ID: inst.ID, Label: inst.Label, Host: hostOf(inst.BaseURL), URL: inst.BaseURL + integrationsPath})
	}
	return out
}

// switchOptions links this panel page with `instance` set, for every instance
// but except.
func (s *Server) switchOptions(rawQuery, except string) []option {
	out := make([]option, 0, len(s.cfg.Instances))
	for _, inst := range s.cfg.Instances {
		if inst.ID == except {
			continue
		}
		out = append(out, option{
			ID:    inst.ID,
			Label: inst.Label,
			Host:  hostOf(inst.BaseURL),
			URL:   "/onshape/panel?" + onshape.WithInstance(rawQuery, inst.ID),
		})
	}
	return out
}

func (s *Server) health(w http.ResponseWriter, r *http.Request) {
	ids := make([]string, 0, len(s.cfg.Instances))
	for _, inst := range s.cfg.Instances {
		ids = append(ids, inst.ID)
	}
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	json.NewEncoder(w).Encode(map[string]any{
		"ok":             true,
		"uptime":         time.Since(s.started).Round(time.Second).String(),
		"instances":      ids,
		"devInstances":   s.cfg.DevInstances,
		"lookupFailures": s.resolver.Failures(),
	})
}

// render writes the page. Headers come before the status: WriteHeader snapshots
// them, so a Content-Type set afterwards is lost.
func (s *Server) render(w http.ResponseWriter, status int, name string, data pageData) {
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.WriteHeader(status)
	if err := s.tmpl.ExecuteTemplate(w, name, data); err != nil {
		s.logger.Error("render failed", slog.String("template", name), slog.String("error", err.Error()))
	}
}

// securityHeaders sets the CSP. Pages that embed a panel allow the instance
// origins as frames; every page may be framed by Onshape only.
func (s *Server) securityHeaders(w http.ResponseWriter, embeds bool) {
	csp := []string{
		"default-src 'none'",
		"script-src 'self'",
		"style-src 'self'",
		"img-src 'self' data:",
		"base-uri 'none'",
		"form-action 'none'",
		"frame-ancestors " + s.frameAncestors,
	}
	if embeds {
		csp = append(csp, "frame-src "+s.frameSrc)
	}
	w.Header().Set("Content-Security-Policy", strings.Join(csp, "; "))
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Referrer-Policy", "strict-origin-when-cross-origin")
}

func staticHeaders(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// FileServerFS would list a directory; /static/ serves files only.
		if r.URL.Path == "" || strings.HasSuffix(r.URL.Path, "/") {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Cache-Control", "public, max-age=300")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		next.ServeHTTP(w, r)
	})
}

func hostOf(origin string) string {
	return strings.TrimPrefix(strings.TrimPrefix(origin, "https://"), "http://")
}

func mustJSON(v any) string {
	b, err := json.Marshal(v)
	if err != nil {
		panic(err)
	}
	return string(b)
}

// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Command gateway serves integrations.carbon.ms: one Onshape App Store
// listing in front of app.carbon.ms and app.eu.carbon.ms.
package main

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/crbnos/carbon/apps/integrations-gateway/internal/config"
	"github.com/crbnos/carbon/apps/integrations-gateway/internal/lookup"
	"github.com/crbnos/carbon/apps/integrations-gateway/internal/web"
)

func main() {
	logger := slog.New(slog.NewJSONHandler(os.Stdout, nil))
	cfg, err := config.FromEnv(os.Getenv)
	if err != nil {
		logger.Error("configuration invalid", slog.String("error", err.Error()))
		os.Exit(2)
	}
	if cfg.DevInstances {
		logger.Warn("GATEWAY_INSTANCES overrides the production instance list; never set it in production")
	}
	resolver := lookup.NewResolver(cfg, lookup.NewClient(), logger)
	server, err := web.New(cfg, resolver, logger)
	if err != nil {
		logger.Error("startup failed", slog.String("error", err.Error()))
		os.Exit(1)
	}

	httpServer := &http.Server{
		Addr:              cfg.Addr,
		Handler:           server.Handler(),
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       10 * time.Second,
		WriteTimeout:      30 * time.Second,
		IdleTimeout:       60 * time.Second,
		MaxHeaderBytes:    64 << 10,
	}

	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()
	go func() {
		ids := make([]string, 0, len(cfg.Instances))
		for _, inst := range cfg.Instances {
			ids = append(ids, inst.ID+"="+inst.BaseURL)
		}
		logger.Info("listening", slog.String("addr", cfg.Addr), slog.Any("instances", ids))
		if err := httpServer.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			logger.Error("server stopped", slog.String("error", err.Error()))
			os.Exit(1)
		}
	}()
	<-ctx.Done()
	shutdownCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	_ = httpServer.Shutdown(shutdownCtx)
}

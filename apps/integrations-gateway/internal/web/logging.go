// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

package web

import (
	"context"
	"log/slog"
	"net/http"
	"time"
)

type ctxKey struct{}

// requestAttrs collects what a handler wants in the access log line.
type requestAttrs struct{ attrs []slog.Attr }

func logRequest(r *http.Request, attrs ...slog.Attr) {
	if ra, ok := r.Context().Value(ctxKey{}).(*requestAttrs); ok {
		ra.attrs = append(ra.attrs, attrs...)
	}
}

type statusWriter struct {
	http.ResponseWriter
	status int
}

func (w *statusWriter) WriteHeader(code int) {
	if w.status == 0 {
		w.status = code
	}
	w.ResponseWriter.WriteHeader(code)
}

func (w *statusWriter) Write(b []byte) (int, error) {
	if w.status == 0 {
		w.status = http.StatusOK
	}
	return w.ResponseWriter.Write(b)
}

// logged writes one line per request: method, path, status and timing, plus
// what the handler added (mode, instance, reason). The query is never logged;
// it carries Onshape's document, element, user and company identifiers.
func (s *Server) logged(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/healthz" || len(r.URL.Path) > 8 && r.URL.Path[:8] == "/static/" {
			next.ServeHTTP(w, r)
			return
		}
		start := time.Now()
		ra := &requestAttrs{}
		sw := &statusWriter{ResponseWriter: w}
		next.ServeHTTP(sw, r.WithContext(context.WithValue(r.Context(), ctxKey{}, ra)))
		attrs := append([]slog.Attr{
			slog.String("event", "request"),
			slog.String("method", r.Method),
			slog.String("path", r.URL.Path),
			slog.Int("status", sw.status),
			slog.Duration("took", time.Since(start)),
		}, ra.attrs...)
		s.logger.LogAttrs(r.Context(), slog.LevelInfo, "request", attrs...)
	})
}

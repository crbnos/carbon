// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

package lookup

import (
	"context"
	"log/slog"
	"sync"
	"sync/atomic"
	"time"

	"github.com/crbnos/carbon/apps/integrations-gateway/internal/cache"
	"github.com/crbnos/carbon/apps/integrations-gateway/internal/config"
)

// Answer is one instance's reply to "is this Onshape company connected here".
type Answer struct {
	Instance  config.Instance
	Connected bool
	// Err is set when the instance did not answer. A failure counts as "no"
	// for routing and is reported separately.
	Err    error
	Cached bool
	Took   time.Duration
}

// Result holds every instance's answer, in configuration order.
type Result struct {
	Answers []Answer
}

// Connected lists the instances that said yes.
func (r Result) Connected() []config.Instance {
	var out []config.Instance
	for _, a := range r.Answers {
		if a.Err == nil && a.Connected {
			out = append(out, a.Instance)
		}
	}
	return out
}

// Failed lists the instances that did not answer.
func (r Result) Failed() []config.Instance {
	var out []config.Instance
	for _, a := range r.Answers {
		if a.Err != nil {
			out = append(out, a.Instance)
		}
	}
	return out
}

// Resolver fans a lookup out to every instance, with a cache and a deadline
// per call.
type Resolver struct {
	client    *Client
	instances []config.Instance
	cache     *cache.Cache[cacheKey, bool]
	timeout   time.Duration
	posTTL    time.Duration
	negTTL    time.Duration
	logger    *slog.Logger
	failures  map[string]*atomic.Int64
}

type cacheKey struct{ instance, company string }

// NewResolver builds a resolver over cfg's instances.
func NewResolver(cfg config.Config, client *Client, logger *slog.Logger) *Resolver {
	r := &Resolver{
		client:    client,
		instances: cfg.Instances,
		cache:     cache.New[cacheKey, bool](10_000),
		timeout:   cfg.LookupTimeout,
		posTTL:    cfg.CacheTTL,
		negTTL:    cfg.NegativeCacheTTL,
		logger:    logger,
		failures:  map[string]*atomic.Int64{},
	}
	for _, inst := range cfg.Instances {
		r.failures[inst.ID] = &atomic.Int64{}
	}
	return r
}

// Resolve asks every instance in parallel. Each call gets its own deadline,
// so one slow instance never holds the panel open for longer than the
// timeout. Failures are logged as their own event (`lookup_failed`) so they
// can be alerted on apart from the gateway's own errors.
func (r *Resolver) Resolve(ctx context.Context, onshapeCompanyID string) Result {
	answers := make([]Answer, len(r.instances))
	var wg sync.WaitGroup
	for i, inst := range r.instances {
		key := cacheKey{inst.ID, onshapeCompanyID}
		if connected, ok := r.cache.Get(key); ok {
			answers[i] = Answer{Instance: inst, Connected: connected, Cached: true}
			continue
		}
		wg.Add(1)
		go func(i int, inst config.Instance) {
			defer wg.Done()
			callCtx, cancel := context.WithTimeout(ctx, r.timeout)
			defer cancel()
			start := time.Now()
			connected, err := r.client.Lookup(callCtx, inst, onshapeCompanyID)
			took := time.Since(start)
			answers[i] = Answer{Instance: inst, Connected: connected, Err: err, Took: took}
			if err != nil {
				r.failures[inst.ID].Add(1)
				r.logger.Error("lookup failed",
					slog.String("event", "lookup_failed"),
					slog.String("instance", inst.ID),
					slog.Duration("took", took),
					slog.String("error", err.Error()))
				return
			}
			ttl := r.negTTL
			if connected {
				ttl = r.posTTL
			}
			r.cache.Set(key, connected, ttl)
		}(i, inst)
	}
	wg.Wait()
	return Result{Answers: answers}
}

// Failures is the count of failed lookups per instance since start, for the
// health page.
func (r *Resolver) Failures() map[string]int64 {
	out := make(map[string]int64, len(r.failures))
	for id, n := range r.failures {
		out[id] = n.Load()
	}
	return out
}

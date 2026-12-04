// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

package lookup

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"time"

	"github.com/crbnos/carbon/apps/integrations-gateway/internal/config"
)

// ErrRejected is returned when an instance refuses the gateway's signature.
// It points at a secret mismatch, which an alert should name.
var ErrRejected = errors.New("instance rejected the gateway signature")

// Client performs one signed lookup against one instance.
type Client struct {
	HTTP *http.Client
	Now  func() time.Time
}

// NewClient returns a client with sane transport limits. The per-call
// deadline comes from the caller's context.
func NewClient() *Client {
	return &Client{
		HTTP: &http.Client{
			// Never follow redirects: a redirect would drop the signed query.
			CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
			Transport: &http.Transport{
				MaxIdleConns:        16,
				MaxIdleConnsPerHost: 8,
				IdleConnTimeout:     90 * time.Second,
				ForceAttemptHTTP2:   true,
			},
		},
		Now: time.Now,
	}
}

// Lookup reports whether onshapeCompanyID is connected on inst.
func (c *Client) Lookup(ctx context.Context, inst config.Instance, onshapeCompanyID string) (bool, error) {
	rawQuery := "onshapeCompanyId=" + url.QueryEscape(onshapeCompanyID)
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, inst.BaseURL+Path+"?"+rawQuery, nil)
	if err != nil {
		return false, err
	}
	timestamp := strconv.FormatInt(c.Now().Unix(), 10)
	req.Header.Set(HeaderTimestamp, timestamp)
	req.Header.Set(HeaderSignature, Sign([]byte(inst.LookupSecret), timestamp, http.MethodGet, Path, rawQuery))
	req.Header.Set("Accept", "application/json")
	req.Header.Set("User-Agent", "carbon-integrations-gateway/1")

	res, err := c.HTTP.Do(req)
	if err != nil {
		return false, err
	}
	defer res.Body.Close()
	body, err := io.ReadAll(io.LimitReader(res.Body, 4<<10))
	if err != nil {
		return false, err
	}
	switch res.StatusCode {
	case http.StatusOK:
	case http.StatusUnauthorized:
		return false, ErrRejected
	default:
		return false, fmt.Errorf("instance answered HTTP %d", res.StatusCode)
	}
	var answer struct {
		Connected *bool `json:"connected"`
	}
	if err := json.Unmarshal(body, &answer); err != nil || answer.Connected == nil {
		return false, fmt.Errorf("instance answered an unreadable body")
	}
	return *answer.Connected, nil
}

// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Package lookup asks each Carbon instance whether an Onshape company is
// connected there. The gateway routes; the instances classify.
package lookup

import (
	"crypto/hmac"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"strconv"
	"time"
)

// Request signing, shared with the instance side (packages/ee, gateway-signature.ts).
const (
	HeaderTimestamp = "X-Carbon-Gateway-Timestamp"
	HeaderSignature = "X-Carbon-Gateway-Signature"
	// MaxSkew is how far a request's timestamp may be from the verifier's clock.
	MaxSkew = 5 * time.Minute
	// Path is the lookup route on every instance.
	Path = "/api/integrations/onshape-v2/lookup"
)

// Canonical is the signed string: timestamp, method, path and the raw query
// (without `?`), each on its own line.
func Canonical(timestamp, method, path, rawQuery string) string {
	return timestamp + "\n" + method + "\n" + path + "\n" + rawQuery
}

// Sign returns the `v1=<hex hmac-sha256>` signature of a request.
func Sign(secret []byte, timestamp, method, path, rawQuery string) string {
	mac := hmac.New(sha256.New, secret)
	mac.Write([]byte(Canonical(timestamp, method, path, rawQuery)))
	return "v1=" + hex.EncodeToString(mac.Sum(nil))
}

// Verify checks a signature and that its timestamp is within MaxSkew of now.
// Used by the fake instance and the tests; the real instances verify in
// TypeScript with the same rule.
func Verify(secret []byte, now time.Time, timestamp, signature, method, path, rawQuery string) bool {
	ts, err := strconv.ParseInt(timestamp, 10, 64)
	if err != nil {
		return false
	}
	if d := now.Sub(time.Unix(ts, 0)); d > MaxSkew || d < -MaxSkew {
		return false
	}
	want := Sign(secret, timestamp, method, path, rawQuery)
	return subtle.ConstantTimeCompare([]byte(want), []byte(signature)) == 1
}

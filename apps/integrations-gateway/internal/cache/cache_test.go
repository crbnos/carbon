// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

package cache

import (
	"testing"
	"time"
)

func TestGetSetExpiry(t *testing.T) {
	c := New[string, int](10)
	now := time.Unix(1_000, 0)
	c.now = func() time.Time { return now }

	c.Set("a", 1, time.Minute)
	if v, ok := c.Get("a"); !ok || v != 1 {
		t.Fatalf("Get = %v, %v", v, ok)
	}
	now = now.Add(time.Minute)
	if _, ok := c.Get("a"); ok {
		t.Fatal("entry should have expired")
	}
	if c.Len() != 0 {
		t.Fatal("expired entry should be removed on read")
	}
}

func TestEvictionKeepsBound(t *testing.T) {
	c := New[int, int](3)
	now := time.Unix(1_000, 0)
	c.now = func() time.Time { return now }
	c.Set(1, 1, time.Second)
	c.Set(2, 2, time.Minute)
	c.Set(3, 3, time.Minute)
	now = now.Add(2 * time.Second) // 1 expired
	c.Set(4, 4, time.Minute)
	if c.Len() != 3 {
		t.Fatalf("Len = %d, want 3", c.Len())
	}
	if _, ok := c.Get(1); ok {
		t.Fatal("expired entry should be the first evicted")
	}
	c.Set(5, 5, time.Minute) // nothing expired: an arbitrary entry goes
	if c.Len() != 3 {
		t.Fatalf("Len = %d, want 3", c.Len())
	}
}

func TestZeroTTLIsNoop(t *testing.T) {
	c := New[string, bool](2)
	c.Set("x", true, 0)
	if c.Len() != 0 {
		t.Fatal("zero ttl should not store")
	}
}

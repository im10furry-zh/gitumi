/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

package server

import (
	"encoding/json"
	"io"
	"net/http"
	"strconv"
	"strings"
	"sync/atomic"
	"time"
)

// Secondary limits apply to all API calls; primary limits apply per resource.
type windows struct {
	core, search, shared, reserve atomic.Int64
}

// A token and an anonymous lookup consume distinct rate-limit buckets.
func (g github) public() github {
	if g.token != "" {
		g.token = ""
		g.limits = g.anonymous
	}
	return g
}

// Concurrent responses may arrive out of order. An earlier response must
// never shorten an existing cooldown.
func extend(window *atomic.Int64, until int64) {
	for old := window.Load(); old < until; old = window.Load() {
		if window.CompareAndSwap(old, until) {
			return
		}
	}
}

func retryAfter(h http.Header, now int64) int64 {
	raw := h.Get("Retry-After")
	if seconds, err := strconv.ParseInt(raw, 10, 32); err == nil && seconds > 0 {
		return now + seconds
	}
	if at, err := http.ParseTime(raw); err == nil && at.Unix() > now {
		return at.Unix()
	}
	return 0
}

func (g github) resource(path string) *atomic.Int64 {
	if strings.HasPrefix(path, "/search/") {
		return &g.limits.search
	}
	return &g.limits.core
}
func (g github) pause(path string) int64 {
	if g.limits == nil {
		return 0
	}
	return max(g.resource(path).Load(), g.limits.shared.Load())
}

func (g github) recordLimit(path string, res *http.Response) bool {
	now := time.Now().Unix()
	remain := res.Header.Get("X-RateLimit-Remaining")
	reset, _ := strconv.ParseInt(res.Header.Get("X-RateLimit-Reset"), 10, 64)
	retry := retryAfter(res.Header, now)
	primary := remain == "0"
	secondary := !primary && (res.StatusCode == 429 || res.StatusCode == 403 && retry > now)
	if res.StatusCode == 403 && !primary && !secondary {
		var body struct{ Message string }
		_ = json.NewDecoder(io.LimitReader(res.Body, 16384)).Decode(&body)
		secondary = strings.Contains(strings.ToLower(body.Message), "rate limit")
	}
	if g.limits != nil {
		if primary {
			reset = max(reset, retry)
			if reset <= now {
				reset = now + 60
			}
			extend(g.resource(path), reset)
		}
		if secondary {
			if retry <= now {
				retry = now + 60
			}
			extend(&g.limits.shared, retry)
		}
		// Reserve core requests for feeds and project metadata.
		if n, err := strconv.Atoi(remain); err == nil && n <= 8 && g.resource(path) == &g.limits.core && reset > now {
			extend(&g.limits.reserve, reset)
		}
	}
	return primary || secondary
}

func (g github) retryTime() int64 {
	now := time.Now().Unix()
	if until := g.pause("/search/issues"); until > now {
		return until
	}
	if until := g.pause("/users/"); until > now {
		return until
	}
	return now + 60
}
func (g github) detailRetry() int64 {
	until := g.pause("/repos/")
	if g.limits != nil {
		until = max(until, g.limits.reserve.Load())
	}
	return until
}

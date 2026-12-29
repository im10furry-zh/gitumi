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
	core, search, shared atomic.Int64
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
	delay, _ := strconv.ParseInt(res.Header.Get("Retry-After"), 10, 64)
	primary := remain == "0"
	secondary := res.StatusCode == 429 && !primary || delay > 0
	if res.StatusCode == 403 && !primary && !secondary {
		var body struct{ Message string }
		_ = json.NewDecoder(io.LimitReader(res.Body, 16384)).Decode(&body)
		secondary = strings.Contains(strings.ToLower(body.Message), "rate limit")
	}
	if g.limits != nil {
		if primary {
			if reset <= now {
				reset = now + 60
			}
			g.resource(path).Store(reset)
		}
		if secondary {
			if delay <= 0 {
				delay = 60
			}
			g.limits.shared.Store(now + delay)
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
func (g github) detailRetry() time.Time {
	until := g.pause("/repos/")
	if g.reserve != nil {
		until = max(until, g.reserve.Load())
	}
	return time.Unix(max(time.Now().Unix()+1, until), 0)
}

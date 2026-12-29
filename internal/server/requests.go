/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

package server

import (
	"context"
	"strings"
	"sync"
)

// Hold a slot per resource only while filling its cache. A caller waiting on
// the same slot rechecks SQLite after acquisition instead of borrowing the
// result (and cancellation) of the first request.
type requests struct {
	mu   sync.Mutex
	busy map[string]chan struct{}
}

func (q *requests) acquire(ctx context.Context, key string) (func(), error) {
	key = strings.ToLower(key)
	for {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		q.mu.Lock()
		if wait := q.busy[key]; wait != nil {
			q.mu.Unlock()
			select {
			case <-ctx.Done():
				return nil, ctx.Err()
			case <-wait:
				continue
			}
		}
		if q.busy == nil {
			q.busy = make(map[string]chan struct{})
		}
		done := make(chan struct{})
		q.busy[key] = done
		q.mu.Unlock()
		return func() {
			q.mu.Lock()
			delete(q.busy, key)
			close(done)
			q.mu.Unlock()
		}, nil
	}
}

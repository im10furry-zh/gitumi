/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

package server

import (
	"context"
	"encoding/json"
	"strconv"
	"strings"
	"time"
)

// Ask only for numeric counters. The query and the GraphQL endpoint are fixed
// by the server, and the project and IID come from a known public snapshot.
const labStatsQuery = `query ChangeSummary($path: ID!, $number: String!) {
  project(fullPath: $path) {
    fullPath visibility
    mergeRequest(iid: $number) {
      iid updatedAt commitCount
      diffStatsSummary { additions deletions fileCount }
    }
  }
}`

type labSummary struct {
	Data struct {
		Project struct {
			FullPath, Visibility string
			MergeRequest         struct {
				IID, UpdatedAt   string
				CommitCount      *int
				DiffStatsSummary struct{ Additions, Deletions, FileCount *int }
			}
		}
	}
	Errors []json.RawMessage
}

func (l *gitLab) diff(ctx context.Context, p pull) (changes, error) {
	var result labSummary
	number := strconv.Itoa(p.Number)
	payload, _ := json.Marshal(map[string]any{"query": labStatsQuery, "variables": map[string]string{"path": p.Repo, "number": number}})
	if _, err := l.request(ctx, "/api/graphql", payload, &result); err != nil {
		return changes{}, err
	}
	project := result.Data.Project
	mr := project.MergeRequest
	data := mr.DiffStatsSummary
	expected, e1 := time.Parse(time.RFC3339Nano, p.Updated)
	actual, e2 := time.Parse(time.RFC3339Nano, mr.UpdatedAt)
	// GraphQL may report second precision while REST includes milliseconds.
	if len(result.Errors) > 0 || !strings.EqualFold(project.Visibility, "public") || !strings.EqualFold(project.FullPath, p.Repo) || mr.IID != number ||
		e1 != nil || e2 != nil || actual.Unix() != expected.Unix() || data.Additions == nil || data.Deletions == nil || data.FileCount == nil || mr.CommitCount == nil {
		return changes{}, errMissing
	}
	return changes{Additions: *data.Additions, Deletions: *data.Deletions, Files: *data.FileCount, Commits: *mr.CommitCount}, nil
}

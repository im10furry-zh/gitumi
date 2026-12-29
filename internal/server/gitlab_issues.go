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
	"errors"
	"strconv"
	"strings"
	"time"
)

// GitLab.com doesn't support scope=all on the instance-wide REST endpoint.
// The public GraphQL connection lists issues directly by author instead.
func (a *app) graphIssues(q issueQuery) bool {
	return a.lab != nil && strings.EqualFold(a.lab.URL, "https://gitlab.com") && q.number == 0 && !a.validProject(q.subject)
}

const userIssuesQuery = `query Issues($user: String!, $cursor: String) {
    issues(authorUsername: $user, confidential: false, first: 100, after: $cursor) {
        nodes {
            iid title description state type webUrl confidential createdAt closedAt updatedAt
            author { username }
            userNotesCount
            labels(first: 10) { nodes { title } }
        }
        pageInfo { endCursor hasNextPage }
    }
}`

type issueConnection struct {
	Nodes []struct {
		IID, Title, Description, State, Type, WebURL, CreatedAt, UpdatedAt, ClosedAt string
		Confidential                                                                 bool
		UserNotesCount                                                               int
		Author                                                                       struct{ Username string }
		Labels                                                                       struct{ Nodes []struct{ Title string } }
	}
	PageInfo struct {
		EndCursor   string
		HasNextPage bool
	}
}

func (a *app) gitlabUserIssues(ctx context.Context, q issueQuery, page *issuePage) error {
	// Clients use page numbers. Keep opaque cursors in SQLite only, and use
	// the nearest previously read page for ordinary sequential browsing.
	start, cursor := 1, ""
	for n := q.page - 1; n > 0; n-- {
		prev, fresh := a.db.cachedIssues(issueQuery{subject: q.subject, page: n})
		if !fresh {
			continue
		}
		if !prev.HasMore {
			return nil
		}
		if prev.cursor != "" {
			start, cursor = n+1, prev.cursor
			break
		}
	}
	for n := start; n <= q.page; n++ {
		var output struct {
			Errors []json.RawMessage
			Data   struct{ Issues *issueConnection }
		}
		vars := map[string]string{"user": q.subject}
		if cursor != "" {
			vars["cursor"] = cursor
		}
		payload, _ := json.Marshal(map[string]any{"query": userIssuesQuery, "variables": vars})
		// Use anonymous visibility even if a service token was configured.
		if _, err := a.lab.do(ctx, "/api/graphql", payload, &output, ""); err != nil {
			return err
		}
		rows := output.Data.Issues
		if rows == nil || len(output.Errors) != 0 || rows.Nodes == nil {
			return errors.New("未能加载 Issue")
		}
		info := rows.PageInfo
		if info.HasNextPage && (info.EndCursor == "" || info.EndCursor == cursor) {
			return errNetwork
		}
		current := issuePage{Items: []issue{}, At: time.Now().UTC().Format(time.RFC3339), Page: n, HasMore: info.HasNextPage, cursor: info.EndCursor}
		for _, raw := range rows.Nodes {
			value, ok := strings.CutPrefix(raw.WebURL, "https://gitlab.com/")
			repo, route, split := strings.Cut(value, "/-/")
			number, err := strconv.Atoi(raw.IID)
			if !ok || !split || !a.validProject(repo) || err != nil || raw.Confidential || !strings.EqualFold(raw.Type, "issue") ||
				route != "issues/"+raw.IID && route != "work_items/"+raw.IID {
				current.Partial = true
				continue
			}
			state := strings.ToLower(raw.State)
			if state == "opened" {
				state = "open"
			}
			labels := make([]string, 0, len(raw.Labels.Nodes))
			for _, label := range raw.Labels.Nodes {
				labels = append(labels, label.Title)
			}
			current.add(q, issue{Author: raw.Author.Username, Repo: repo, Number: number, Title: raw.Title, Body: raw.Description,
				State: state, Created: raw.CreatedAt, Updated: raw.UpdatedAt, Closed: raw.ClosedAt, Comments: raw.UserNotesCount, Labels: labels})
		}
		if n == q.page {
			*page = current
			return nil
		}
		if err := a.db.saveIssues(issueQuery{subject: q.subject, page: n}, current); err != nil {
			return err
		}
		if !current.HasMore {
			return nil
		}
		cursor = current.cursor
	}
	return nil
}

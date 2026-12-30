/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

package server

import (
	"encoding/json"
	"fmt"
	"strconv"
	"strings"
)

type notice struct {
	queuedMessage
	src *app
}

func (n notice) label() string {
	value := map[string]string{
		"open": "新建 PR", "close": "PR 已关闭", "merge": "PR 已合并",
		"issue": "新建 Issue", "resolve": "Issue 已关闭", "star": "Star 里程碑",
	}[n.Kind]
	if n.src.lab != nil {
		return strings.Replace(value, "PR", "MR", 1)
	}
	return value
}

func (n notice) projectName() string {
	return strings.ReplaceAll(n.Repo, ".", "．")
}

func (n notice) detail(origin string) string {
	if n.Kind == "star" {
		return fmt.Sprintf("%s · %d Stars\n%s%s/stars", n.projectName(), n.Number, origin, n.src.subjectPath(n.Repo))
	}
	section, number := "pr", "#"
	if n.Kind == "issue" || n.Kind == "resolve" {
		section = "issues"
	} else if n.src.lab != nil {
		number = "!"
	}
	path := n.src.detailPath(n.Repo, section, n.Repo, n.Number)
	title := ""
	if n.Title != "" {
		title = " · " + n.Title
	}
	return fmt.Sprintf("%s %s%d%s\n%s%s", n.projectName(), number, n.Number, title, origin, path)
}

type noticeSummary struct {
	first  notice
	order  []string
	counts map[string]int
}

func (s *noticeSummary) add(label string) {
	if s.counts[label] == 0 {
		s.order = append(s.order, label)
	}
	s.counts[label]++
}

func (s *noticeSummary) parts() []string {
	parts := make([]string, 0, len(s.order))
	for _, label := range s.order {
		value := label
		if !strings.HasSuffix(label, " Stars") {
			value += " " + strconv.Itoa(s.counts[label])
		}
		parts = append(parts, value)
	}
	return parts
}

func summarizeNotices(origin string, items []notice) []string {
	byRepo := map[string]*noticeSummary{}
	var grouped []*noticeSummary
	for _, n := range items {
		key := n.src.prefix() + ":" + strings.ToLower(n.Repo)
		group := byRepo[key]
		if group == nil {
			group = &noticeSummary{first: n, counts: map[string]int{}}
			byRepo[key] = group
			grouped = append(grouped, group)
		}
		label := n.label()
		if n.Kind == "star" {
			label = strconv.Itoa(n.Number) + " Stars"
		}
		group.add(label)
	}
	lines := make([]string, 0, len(grouped))
	for _, group := range grouped {
		first := group.first
		lines = append(lines, first.projectName()+" · "+strings.Join(group.parts(), " · ")+"\n"+origin+first.src.subjectPath(first.Repo))
	}
	return lines
}

// Reserve room for the signed envelope. Large bursts collapse into counts
// instead of generating a succession of notifications in the same group.
func (b *notificationBatch) message(origin string) string {
	var lines []string
	if n := len(b.immediate); n == 1 {
		update := b.immediate[0]
		lines = append(lines, "Gitumi · "+update.label(), update.detail(origin))
	} else if n > 1 {
		lines = append(lines, fmt.Sprintf("Gitumi · %d 条动态", n))
		if n > 12 {
			lines = append(lines, summarizeNotices(origin, b.immediate)...)
		} else {
			for _, item := range b.immediate {
				lines = append(lines, item.label()+" · "+item.detail(origin))
			}
		}
	}
	if len(b.digest) > 0 {
		lines = append(lines, "Gitumi · 每日汇总")
		lines = append(lines, summarizeNotices(origin, b.digest)...)
	}
	text := strings.Join(lines, "\n")
	raw, _ := json.Marshal(text)
	if len(raw) <= 16000 {
		return text
	}
	summary := noticeSummary{counts: map[string]int{}}
	for _, items := range [][]notice{b.immediate, b.digest} {
		for _, n := range items {
			summary.add(n.label())
		}
	}
	return lines[0] + "\n" + strings.Join(summary.parts(), "\n") + "\n" + origin
}

/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

package server

import (
	"fmt"
	"html"
	"regexp"
	"strconv"
	"strings"
	"time"
)

const siteName = "Gitumi"

type pageText struct {
	Language, Locale, Feed, Stats, Stars, Timeline, Merged, Open, Closed, Profile string
}

// Honor Accept-Language priorities without varying the canonical URL.
func metadataText(language string) pageText {
	english := pageText{"en", "en_US", "Public PRs", "Analytics", "Star charts", "Timeline", "Merged", "Open", "Closed", "GitHub profile"}
	selected := english
	best := 0.0
	for part := range strings.SplitSeq(strings.ToLower(language), ",") {
		tag, params, hasWeight := strings.Cut(strings.TrimSpace(part), ";")
		weight := 1.0
		if hasWeight {
			raw := strings.TrimPrefix(strings.TrimSpace(params), "q=")
			weight, _ = strconv.ParseFloat(raw, 64)
		}
		if !(weight > best && weight <= 1) {
			continue
		}
		tag = strings.ReplaceAll(strings.TrimSpace(tag), "_", "-")
		base, _, _ := strings.Cut(tag, "-")
		switch base {
		case "zh", "yue":
			if !strings.Contains(tag, "hans") && (base == "yue" || traditionalChinese.MatchString(tag)) {
				selected = pageText{"zh-TW", "zh_TW", "公開 PR", "統計分析", "Star 圖", "時間軸", "已合併", "進行中", "已關閉", "GitHub 個人頁面"}
			} else {
				selected = pageText{"zh-CN", "zh_CN", "公开 PR", "统计分析", "Star 图", "时间轴", "已合并", "进行中", "已关闭", "GitHub 个人主页"}
			}
		case "ja":
			selected = pageText{"ja", "ja_JP", "公開 PR", "統計", "スターグラフ", "タイムライン", "マージ済", "オープン", "クローズ", "GitHub プロフィール"}
		case "en":
			selected = english
		default:
			continue
		}
		best = weight
		if best == 1 {
			break
		}
	}
	return selected
}

var (
	traditionalChinese = regexp.MustCompile(`-(hant|hk|tw|mo)(-|$)`)
	markup             = regexp.MustCompile(`(?is)<!--.*?(?:-->|\z)|(?:\x60{3}|~~~).*?(?:\x60{3}|~~~|\z)|<(?:script|style)\b[^>]*>.*?(?:</(?:script|style)>|\z)|<[^<>\n]+>|!\[[^\]\n]*\]\([^)\n]*\)`)
	inlineLink         = regexp.MustCompile(`\[([^\]\n]+)\]\([^)\n]*\)`)
	blockPrefix        = regexp.MustCompile(`(?m)^\s*(?:#{1,6}\s+|[-+*>]\s+|\d+[.)]\s+)`)
	emphasis           = strings.NewReplacer("*", "", "~", "", "\x60", "")
)

// Metadata is plain text. The original source stays intact in the page body.
func excerpt(raw string) string {
	if len(raw) > 16384 {
		raw = raw[:16384]
	}
	s := markup.ReplaceAllString(html.UnescapeString(raw), " ")
	s = inlineLink.ReplaceAllString(s, "$1")
	s = blockPrefix.ReplaceAllString(s, "")
	return strings.Join(strings.Fields(emphasis.Replace(s)), " ")
}

func shorten(s string, limit int) string {
	if text := []rune(s); len(text) > limit {
		return strings.TrimSpace(string(text[:limit-1])) + "…"
	}
	return s
}

func (p webPage) subjectLabel() string {
	if strings.Contains(p.Login, "/") {
		return p.Login
	}
	return "@" + p.Login
}

func (p webPage) feedDescription(data snapshot, section string, open, merged int) string {
	name := p.subjectLabel() + " · " + p.Platform + " " + p.Short
	switch section {
	case "stats":
		name += " · " + p.Text.Stats
	case "timeline":
		name += " · " + p.Text.Timeline
	}
	n := len(data.Items)
	total := fmt.Sprintf("%d %s", n, p.Short)
	if p.Text.Language == "en" && n != 1 {
		total += "s"
	}
	if data.Partial {
		switch p.Text.Language {
		case "zh-CN":
			total = "已加载 " + total
		case "zh-TW":
			total = "已載入 " + total
		case "ja":
			total = "取得済み " + total
		default:
			total += " loaded"
		}
	}
	description := fmt.Sprintf("%s · %s · %s %d · %s %d · %s %d", name, total, p.Text.Open, open, p.Text.Merged, merged, p.Text.Closed, n-open-merged)
	if section == "" {
		bio := data.User.Bio
		if data.Project != nil && data.Project.Description != "" {
			bio = data.Project.Description
		}
		if text := excerpt(bio); text != "" {
			description += " · " + text
		}
	}
	return description
}

func (p webPage) issueDescription() string {
	label := p.subjectLabel()
	switch p.Text.Language {
	case "zh-CN":
		return label + " 的 " + p.Platform + " 公开 Issues · 进行中与已关闭的议题"
	case "zh-TW":
		return label + " 的 " + p.Platform + " 公開 Issues · 進行中與已關閉的議題"
	case "ja":
		return label + " の " + p.Platform + " 公開 Issues · オープンとクローズ済みの課題"
	default:
		if strings.Contains(p.Login, "/") {
			return "Open and closed public issues in " + label + " on " + p.Platform
		}
		return "Public issues opened by " + label + " on " + p.Platform
	}
}

func (p *webPage) metadata(kind string, entity map[string]any) {
	p.Title = p.Heading + " · " + siteName
	p.Description = shorten(p.Description, 160)
	if p.NoIndex {
		return
	}
	if entity == nil {
		items := make([]map[string]any, 0, len(p.Links))
		for i, link := range p.Links {
			u := link.URL
			if strings.HasPrefix(u, "/") {
				u = p.Origin + u
			}
			items = append(items, map[string]any{"@type": "ListItem", "position": i + 1, "name": link.Text, "url": u})
		}
		entity = map[string]any{"@type": "ItemList", "itemListElement": items}
	}
	p.Schema = map[string]any{
		"@context": "https://schema.org", "@type": kind, "name": p.Title, "description": p.Description, "url": p.Canonical, "inLanguage": p.Text.Language,
		"isPartOf":   map[string]string{"@type": "WebSite", "name": siteName, "url": p.Origin + "/"},
		"mainEntity": entity,
	}
}

type pageDetail struct {
	label, title, body string
	author, authorURL  string
	source, path       string
	created, updated   string
}

func (p *webPage) detail(d pageDetail) {
	p.Canonical = p.Origin + d.path
	p.Heading = shorten(strings.Join(strings.Fields(d.title), " "), 110) + " · " + d.label
	summary := excerpt(d.body)
	if summary == "" {
		summary = excerpt(d.title)
	}
	p.Description = d.label + " · @" + d.author + " · " + summary
	p.Main = d.body
	p.Links = []pageLink{{d.source, d.label, d.created}}
	entity := map[string]any{
		"@type": "CreativeWork", "name": d.title, "url": d.source,
		"author": map[string]string{"@type": "Person", "name": d.author, "url": d.authorURL},
	}
	if _, err := time.Parse(time.RFC3339, d.created); err == nil {
		entity["dateCreated"] = d.created
	}
	if _, err := time.Parse(time.RFC3339, d.updated); err == nil {
		entity["dateModified"] = d.updated
	}
	p.metadata("WebPage", entity)
}

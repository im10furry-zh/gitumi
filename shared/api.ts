/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

export type State = "open" | "merged" | "closed"

export type Issue = Pick<
    PR,
    "repo" | "number" | "title" | "body" | "comments" | "labels" | "created" | "updated" | "closed" | "long"
> & {
    author: string
    state: "open" | "closed"
}
export type IssuePage = {
    items: Issue[]
    page: number
    total?: number
    hasMore: boolean
    at: string
    partial?: boolean
    warning?: string
    retryAt?: number
}

export interface PR {
    bot?: boolean
    author?: string
    repo: string
    number: number
    title: string
    body: string
    long?: boolean
    labels: string[]
    state: State
    draft: boolean
    comments: number
    created: string
    updated: string
    merged: string
    closed: string
}

export interface Diff {
    additions: number
    deletions: number
    changed_files: number
    commits: number
    review_comments: number
    review_count?: number
    languages?: Record<string, number>
}

export interface Feed {
    pages?: number
    limit?: number
    hasMore?: boolean
    project?: RepoInfo
    user: { login: string; name: string; bio: string }
    total: number
    partial: boolean
    items: PR[]
    id: number
    at: string
    changes: Record<string, Diff>
    warning?: string
    retryAt?: number
}

export type StarPoint = { day: string; count: number; added?: number }
export type RepoInfo = {
    full_name: string
    fork?: boolean
    stargazers_count: number
    description: string
    language: string
    forks_count: number
    parent?: { full_name: string }
}
export type Catalog = { repos: RepoInfo[]; checked: number; partial: boolean; warning?: string }
export type Kind = "original" | "fork" | "external" | "unknown" | "project"
export type StarData = {
    repo: string
    total: number
    checked: number
    points: StarPoint[]
    source: "github" | "local" | "gitlab"
    sampled?: number
    observed?: number
    partial?: boolean
    more?: boolean
    metric?: "cumulative" | "anchored" | "window" | "retained" | "retained_visible"
    warning?: string
    languages?: Record<string, number>
    kind: Kind
    info?: RepoInfo
}

export const keyFor = (p: PR) => `${p.repo}#${p.number}@${p.updated}`

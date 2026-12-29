/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

// Package web exposes the bundled website to the Go server.
package web

import (
	"embed"
	"io/fs"
)

//go:embed dist
var assets embed.FS

// Files exposes the same Vite output used by the Worker.
func Files() fs.FS {
	files, err := fs.Sub(assets, "dist")
	if err != nil {
		panic(err)
	}
	return files
}

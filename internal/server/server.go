/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

// Package server provides the Gitumi HTTP API and the embedded React site.
package server

import (
	"errors"
	"net/http"
	"os"
)

// Server owns the database handles for GitHub and all configured GitLab instances.
type Server struct {
	http.Handler
	stores            []*store
	stopNotifications func()
}

// Open constructs the site from the deployment's environment.
func Open() (*Server, error) {
	s := &Server{}
	db, err := s.openStore(setting("GITUMI_DB", "gitumi.db"))
	if err != nil {
		return nil, err
	}
	a := &app{
		db: db,
		gh: github{
			client:    client(),
			base:      "https://api.github.com",
			token:     os.Getenv("GITUMI_TOKEN"),
			anonymous: new(windows),
			limits:    new(windows),
		},
	}
	if err = a.readTheme(os.Getenv("GITUMI_THEME")); err != nil {
		return nil, errors.Join(err, s.Close())
	}
	s.Handler, err = s.mountSources(a, os.Getenv("GITUMI_SOURCES"))
	if err != nil {
		return nil, errors.Join(err, s.Close())
	}
	s.mountAdmin(a)
	return s, nil
}

func (s *Server) openStore(path string) (*store, error) {
	db, err := openStore(path)
	if err != nil {
		return nil, err
	}
	s.stores = append(s.stores, db)
	return db, nil
}

// Close releases every opened SQLite database, including partially started sites.
func (s *Server) Close() error {
	if s.stopNotifications != nil {
		s.stopNotifications()
		s.stopNotifications = nil
	}
	var err error
	for _, db := range s.stores {
		err = errors.Join(err, db.Close())
	}
	s.stores = nil
	return err
}

func setting(name, fallback string) string {
	if v := os.Getenv(name); v != "" {
		return v
	}
	return fallback
}

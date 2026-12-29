/* Gitumi
 * Copyright (c) 2026 Gitumi contributors
 *
 *   This file is distributed under the MIT License.
 *   See the LICENSE file in the project root for details.
 */

package main

import (
	"fmt"
	"log"
	"net"
	"net/http"
	"os"
	"time"

	"gitumi/internal/server"
)

// The scratch image has no shell or HTTP client. Check the local database
// through the same HTTP listener without consuming an upstream API request.
func healthcheck(addr string) error {
	_, port, err := net.SplitHostPort(addr)
	if err != nil {
		return err
	}
	c := http.Client{Timeout: 3 * time.Second, Transport: &http.Transport{}}
	res, err := c.Get("http://127.0.0.1:" + port + "/healthz")
	if err != nil {
		return err
	}
	defer res.Body.Close()
	if res.StatusCode != 204 {
		return fmt.Errorf("unhealthy: %s", res.Status)
	}
	return nil
}

func run() error {
	addr := os.Getenv("GITUMI_ADDR")
	if addr == "" {
		addr = "127.0.0.1:8787"
	}
	if len(os.Args) == 2 && os.Args[1] == "healthcheck" {
		return healthcheck(addr)
	}
	app, err := server.Open()
	if err != nil {
		return err
	}
	defer app.Close()
	srv := http.Server{
		Addr:              addr,
		Handler:           app,
		ReadHeaderTimeout: 5 * time.Second,
		IdleTimeout:       60 * time.Second,
	}
	fmt.Println("Open  http://" + srv.Addr)
	return srv.ListenAndServe()
}

func main() {
	if err := run(); err != nil {
		log.Fatal(err)
	}
}

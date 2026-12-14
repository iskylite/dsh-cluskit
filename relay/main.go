// OPS AI Relay is launched by the operating system with one opsrelay:// URI.
// Never log arguments, HTTP errors, or WebSocket frames: these can contain secrets.
package main

import (
	_ "embed"
	"encoding/base64"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"time"

	"github.com/gorilla/websocket"
)

var invalidURI = errors.New("invalid launch URI")

func launch(raw string) (string, string, error) {
	if len(raw) > 2048 || strings.Contains(raw, "#") {
		return "", "", invalidURI
	}
	u, err := url.Parse(raw)
	if err != nil || u.Scheme != "opsrelay" || u.Host != "connect" || u.User != nil || (u.Path != "" && u.Path != "/") || u.RawPath != "" {
		return "", "", invalidURI
	}
	q, err := url.ParseQuery(u.RawQuery)
	if err != nil || len(q) != 2 || len(q["server"]) != 1 || len(q["ticket"]) != 1 {
		return "", "", invalidURI
	}
	ticket := q.Get("ticket")
	key, err := base64.RawURLEncoding.Strict().DecodeString(ticket)
	if len(ticket) != 43 || err != nil || len(key) != 32 {
		return "", "", invalidURI
	}

	origin := q.Get("server")
	server, err := url.Parse(origin)
	if err != nil || server.Hostname() == "" || origin != server.Scheme+"://"+server.Host || strings.ContainsAny(server.Host, "%@") || strings.HasSuffix(server.Host, ":") {
		return "", "", invalidURI
	}
	if p := server.Port(); p != "" {
		if port, err := strconv.ParseUint(p, 10, 16); err != nil || port == 0 {
			return "", "", invalidURI
		}
	}
	switch server.Scheme {
	case "https":
		server.Scheme = "wss"
	case "http":
		switch server.Hostname() {
		case "localhost", "127.0.0.1", "::1":
			server.Scheme = "ws"
		default:
			return "", "", invalidURI
		}
	default:
		return "", "", invalidURI
	}
	server.Path = "/ops-ai-relay/v1"
	return server.String(), ticket, nil
}

func connect(raw string) error {
	address, ticket, err := launch(raw)
	if err != nil {
		return err
	}
	dialer := websocket.Dialer{Proxy: http.ProxyFromEnvironment, HandshakeTimeout: 15 * time.Second}
	conn, _, err := dialer.Dial(address, http.Header{"X-Ops-Relay-Ticket": {ticket}})
	if err != nil {
		return err
	}
	return serve(conn, http.DefaultTransport)
}

//go:embed packaging/install.ps1
var installScript string

func installWindows() error {
	src, err := os.Executable()
	if err != nil {
		return err
	}
	shell := filepath.Join(os.Getenv("SystemRoot"), "System32", "WindowsPowerShell", "v1.0", "powershell.exe")
	if !filepath.IsAbs(shell) {
		return errors.New("missing Windows system root")
	}
	// Pass the executable location as data, never interpolate it into shell code.
	cmd := exec.Command(shell, "-NoProfile", "-NonInteractive", "-Command", installScript)
	cmd.Env = append(os.Environ(), "OPS_RELAY_INSTALLER="+src)
	return cmd.Run()
}

func main() {
	if runtime.GOOS == "windows" && len(os.Args) == 1 {
		if installWindows() != nil {
			os.Exit(1)
		}
		return
	}
	if len(os.Args) != 2 || connect(os.Args[1]) != nil {
		fmt.Fprintln(os.Stderr, "OPS AI Relay: connection unavailable")
		os.Exit(1)
	}
}

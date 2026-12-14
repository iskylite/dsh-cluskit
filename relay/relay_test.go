package main

import (
	"context"
	"encoding/base64"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/gorilla/websocket"
)

var ticket = base64.RawURLEncoding.EncodeToString(make([]byte, 32))

func launchURI(server string) string {
	return "opsrelay://connect?server=" + url.QueryEscape(server) + "&ticket=" + ticket
}

func TestLaunch(t *testing.T) {
	for origin, address := range map[string]string{
		"https://ops.example:443": "wss://ops.example:443/ops-ai-relay/v1",
		"http://127.0.0.1:3080":   "ws://127.0.0.1:3080/ops-ai-relay/v1",
		"http://[::1]:3080":       "ws://[::1]:3080/ops-ai-relay/v1",
	} {
		if addr, key, err := launch(launchURI(origin)); err != nil || addr != address || key != ticket {
			t.Errorf("invalid address for %s", origin)
		}
	}
	for _, origin := range []string{"http://ops.example", "https://ops.example/path", "https://ops.example?query", "https://ops.example#", "https://user@ops.example", "https://ops.example:65536", "file:///tmp", "http://localhost.evil", "ws://localhost", "https:"} {
		if _, _, err := launch(launchURI(origin)); err == nil {
			t.Errorf("accepted %s", origin)
		}
	}
	valid := launchURI("https://ops.example")
	for _, raw := range []string{valid + "&ticket=x", valid + "&other=x", valid + "#x", valid + "x", strings.Replace(valid, "connect", "other", 1)} {
		if _, _, err := launch(raw); err == nil {
			t.Error("unexpected launch")
		}
	}
}

func TestPublicURLs(t *testing.T) {
	for _, raw := range []string{"https://example.org/v1/responses?x=1", "http://api.example.org:8000/data", "https://8.8.8.8", "https://[2606:4700:4700::1111]/"} {
		if !allowedURL(raw) {
			t.Errorf("unexpected rejected URL %s", raw)
		}
	}
	for _, raw := range []string{"file:///tmp/file", "https://user@api.example.org", "https://localhost/v1/chat/completions", "http://api.local/", "http://example.com:0/", "https://example.com:65536", "http://[fe80::1%25en0]:80/", "http://api.example.com/#part"} {
		if allowedURL(raw) {
			t.Errorf("unexpected URL %s", raw)
		}
	}
	for _, s := range []string{"0.1.0.1", "127.0.0.1", "169.254.169.254", "100.64.0.1", "10.0.0.1", "172.20.1.1", "192.168.0.1", "192.0.2.2", "192.0.0.170", "198.18.1.2", "203.0.113.1", "224.0.0.1", "240.0.0.1", "::", "::1", "fe80::1", "fd00::1", "::ffff:192.168.0.1", "64:ff9b::7f00:1", "2001:db8::1", "2002::1", "3fff::1"} {
		if allowedURL("https://" + net.JoinHostPort(s, "443")) {
			t.Errorf("unexpected IP %s", s)
		}
	}
}

func TestPublicDial(t *testing.T) {
	if publicTransport().Proxy != nil {
		t.Fatal("expected isolated transport without proxy")
	}
	public := netip.MustParseAddr("8.8.8.8")
	private := netip.MustParseAddr("10.0.0.1")
	var resolutions, dials int
	lookup := func(ctx context.Context, network, host string) ([]netip.Addr, error) {
		resolutions++
		if host != "api.example.org" {
			t.Fatal("wrong host")
		}
		if resolutions > 1 {
			return []netip.Addr{public, private}, nil
		}
		return []netip.Addr{public}, nil
	}
	dial := func(ctx context.Context, network, addr string) (net.Conn, error) {
		dials++
		if addr != "8.8.8.8:443" {
			t.Fatal("expected validated numeric endpoint")
		}
		client, server := net.Pipe()
		server.Close()
		return client, nil
	}
	open := publicDial(lookup, dial)
	conn, err := open(context.Background(), "tcp", "api.example.org:443")
	if err != nil {
		t.Fatal(err)
	}
	conn.Close()
	if _, err := open(context.Background(), "tcp", "api.example.org:443"); err == nil || dials != 1 || resolutions != 2 {
		t.Fatal("mixed public and private addresses must be rejected before dialing")
	}
}

func TestPublicMethodsAndHeaders(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Query().Get("key") != "value" || r.Header.Get("X-Api-Version") != "3" {
			t.Error("missing API request fields")
		}
		for _, key := range []string{"Cookie", "Proxy-Authorization", "Connection", "X-Hop", "X-Forwarded-For", "Upgrade"} {
			if r.Header.Get(key) != "" {
				t.Errorf("received forbidden header %s", key)
			}
		}
		w.Header().Set("X-Method", r.Method)
		w.Header().Set("Set-Cookie", "forbidden")
		w.Header().Set("Connection", "X-Hop")
		w.Header().Set("X-Hop", "forbidden")
		w.Header().Set("Proxy-Authenticate", "forbidden")
		w.WriteHeader(http.StatusOK)
	}))
	defer server.Close()
	target, _ := url.Parse(server.URL)
	for _, method := range []string{"GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS", "CONNECT", "TRACE"} {
		input := frame{URL: "http://example.org/api?key=value", Method: method, Headers: map[string]string{
			"x-api-version": "3", "cookie": "secret", "Proxy-Authorization": "secret", "connection": "X-Hop", "x-hop": "secret", "X-Forwarded-For": "forbidden", "Upgrade": "websocket",
		}}
		var headers map[string]string
		err := forward(context.Background(), localTransport{target}, input, func(out frame) error {
			if out.Type == "headers" {
				headers = out.Headers
			}
			return nil
		})
		if method == "CONNECT" || method == "TRACE" {
			if err == nil {
				t.Fatal("unexpected accepted method")
			}
			continue
		}
		if err != nil || headers["x-method"] != method {
			t.Errorf("method %s failed: %v", method, err)
		}
		for _, key := range []string{"connection", "x-hop", "set-cookie", "proxy-authenticate"} {
			if headers[key] != "" {
				t.Errorf("unexpected response header %s", key)
			}
		}
	}
}

type localTransport struct{ target *url.URL }

func (l localTransport) RoundTrip(req *http.Request) (*http.Response, error) {
	q := req.Clone(req.Context())
	q.URL.Scheme = l.target.Scheme
	q.URL.Host = l.target.Host
	return http.DefaultTransport.RoundTrip(q)
}

func TestRelay(t *testing.T) {
	dshHeaders := map[string]string{
		"x-api-key": "fixture", "anthropic-version": "2023-06-01",
		"anthropic-beta": "fixture-beta", "x-deepseek-harness-compact": "1",
	}
	canceled := make(chan struct{}, 2)
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		if r.URL.Path == "/anthropic/v1/messages" {
			for k, v := range dshHeaders {
				if r.Header.Get(k) != v {
					t.Errorf("missing DSH header %s", k)
				}
			}
			w.WriteHeader(http.StatusOK)
			return
		}
		if r.Method != "POST" || r.Header.Get("Cookie") != "" || r.Header.Get("Authorization") != "Bearer fixture" {
			t.Error("invalid upstream request")
		}
		switch string(body) {
		case "wait":
			w.Header().Set("Content-Type", "text/event-stream")
			io.WriteString(w, "data: 1\n\n")
			w.(http.Flusher).Flush()
			<-r.Context().Done()
			canceled <- struct{}{}
		case "error":
			w.Header().Set("Set-Cookie", "secret")
			w.WriteHeader(http.StatusTooManyRequests)
			io.WriteString(w, "busy")
		case "redirect":
			w.Header().Set("Location", "/forbidden")
			w.WriteHeader(http.StatusTemporaryRedirect)
		default:
			t.Error("unexpected HTTP exchange")
		}
	}))
	defer upstream.Close()
	mockURL, _ := url.Parse(upstream.URL)
	proxy := make(chan *websocket.Conn, 1)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("X-Ops-Relay-Ticket") != ticket || r.URL.Path != "/ops-ai-relay/v1" {
			t.Error("invalid upgrade")
		}
		u := websocket.Upgrader{}
		ws, err := u.Upgrade(w, r, nil)
		if err != nil {
			t.Error(err)
			return
		}
		proxy <- ws
	}))
	defer server.Close()
	address, key, _ := launch(launchURI(server.URL))
	client, _, err := websocket.DefaultDialer.Dial(address, http.Header{"X-Ops-Relay-Ticket": {key}})
	if err != nil {
		t.Fatal(err)
	}
	defer client.Close()
	done := make(chan error, 1)
	go func() { done <- serve(client, localTransport{mockURL}) }()
	ws := <-proxy
	defer ws.Close()
	ws.SetReadDeadline(time.Now().Add(5 * time.Second))
	write := func(f frame) {
		t.Helper()
		if err := ws.WriteJSON(f); err != nil {
			t.Fatal(err)
		}
	}
	read := func(id, kind string) frame {
		t.Helper()
		var out frame
		if err := ws.ReadJSON(&out); err != nil {
			t.Fatal(err)
		}
		if out.ID != id || out.Type != kind {
			t.Fatalf("got %s %s; expected %s %s", out.ID, out.Type, id, kind)
		}
		return out
	}
	request := func(id, body string) {
		write(frame{Type: "request", ID: id, URL: "https://api.deepseek.com/chat/completions", Headers: map[string]string{"authorization": "Bearer fixture", "cookie": "forbidden"}, Data: []byte(body)})
	}
	waitCanceled := func() {
		select {
		case <-canceled:
		case <-time.After(3 * time.Second):
			t.Fatal("upstream still running")
		}
	}
	write(frame{Type: "request", ID: "dsh", URL: "https://api.deepseek.com/anthropic/v1/messages", Headers: dshHeaders, Data: []byte("{}")})
	if read("dsh", "headers").Status != 200 {
		t.Fatal("unexpected DSH status")
	}
	read("dsh", "end")
	request("a", "wait")
	if read("a", "headers").Headers["content-type"] != "text/event-stream" || string(read("a", "chunk").Data) != "data: 1\n\n" {
		t.Fatal("missing SSE prefix")
	}
	request("b", "error")
	h := read("b", "headers")
	if h.Status != 429 || h.Headers["set-cookie"] != "" || string(read("b", "chunk").Data) != "busy" {
		t.Fatal("HTTP response mismatch")
	}
	read("b", "end")
	request("c", "redirect")
	if read("c", "headers").Status != 307 {
		t.Fatal("followed redirect")
	}
	read("c", "end")
	write(frame{Type: "request", ID: "d", URL: "https://127.0.0.1/"})
	read("d", "error")
	write(frame{Type: "cancel", ID: "a"})
	waitCanceled()
	request("e", "wait")
	read("e", "headers")
	read("e", "chunk")
	write(frame{Type: "stop"})
	waitCanceled()
	select {
	case err := <-done:
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("relay did not stop")
	}
}

package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/gorilla/websocket"
)

const (
	maxBody          = 16 << 20
	maxActive        = 16
	heartbeatTimeout = 95 * time.Second
)

type frame struct {
	Type    string            `json:"type"`
	ID      string            `json:"id,omitempty"`
	Method  string            `json:"method,omitempty"`
	URL     string            `json:"url,omitempty"`
	Headers map[string]string `json:"headers,omitempty"`
	Data    []byte            `json:"data,omitempty"`
	Status  int               `json:"status,omitempty"`
	Error   string            `json:"error,omitempty"`
}

func forward(ctx context.Context, transport http.RoundTripper, input frame, send func(frame) error) error {
	if !allowedURL(input.URL) || len(input.Data) > maxBody {
		return errors.New("unsupported request")
	}
	method := strings.ToUpper(input.Method)
	switch method {
	case "":
		method = http.MethodPost
	case "GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS":
	default:
		return errors.New("unsupported request method")
	}
	req, err := http.NewRequestWithContext(ctx, method, input.URL, bytes.NewReader(input.Data))
	if err != nil {
		return err
	}
	original := make(http.Header)
	for k, v := range input.Headers {
		original.Add(k, v)
	}
	for k, v := range filteredHeaders(original, true) {
		req.Header.Set(k, v)
	}

	// RoundTrip performs a single exchange and never follows a Location header.
	response, err := transport.RoundTrip(req)
	if err != nil {
		return err
	}
	defer response.Body.Close()
	if response.StatusCode < 200 {
		return errors.New("unexpected protocol upgrade")
	}
	headers := filteredHeaders(response.Header, false)
	if err := send(frame{Type: "headers", ID: input.ID, Status: response.StatusCode, Headers: headers}); err != nil {
		return err
	}
	buf := make([]byte, 32<<10)
	for {
		n, err := response.Body.Read(buf)
		if n > 0 {
			if writeErr := send(frame{Type: "chunk", ID: input.ID, Data: buf[:n]}); writeErr != nil {
				return writeErr
			}
		}
		if err == io.EOF {
			return send(frame{Type: "end", ID: input.ID})
		}
		if err != nil {
			return err
		}
	}
}

func serve(conn *websocket.Conn, transport http.RoundTripper) error {
	if transport == http.DefaultTransport {
		outbound := publicTransport()
		defer outbound.CloseIdleConnections()
		transport = outbound
	}
	ctx, cancel := context.WithCancel(context.Background())
	var workers sync.WaitGroup
	defer func() {
		cancel()
		conn.Close()
		workers.Wait()
	}()

	conn.SetReadLimit(4*((maxBody+2)/3) + (64 << 10))
	ping := conn.PingHandler()
	conn.SetPingHandler(func(data string) error {
		conn.SetReadDeadline(time.Now().Add(heartbeatTimeout))
		return ping(data)
	})

	var writer sync.Mutex
	send := func(out frame) error {
		writer.Lock()
		defer writer.Unlock()
		conn.SetWriteDeadline(time.Now().Add(10 * time.Second))
		err := conn.WriteJSON(out)
		if err != nil {
			conn.Close()
		}
		return err
	}

	active := make(map[string]context.CancelFunc)
	var mu sync.Mutex
	for {
		conn.SetReadDeadline(time.Now().Add(heartbeatTimeout))
		kind, data, err := conn.ReadMessage()
		if err != nil {
			if websocket.IsCloseError(err, websocket.CloseNormalClosure) {
				return nil
			}
			return err
		}
		var input frame
		if kind != websocket.TextMessage || json.Unmarshal(data, &input) != nil {
			return errors.New("invalid frame")
		}
		if input.Type == "stop" {
			cancel()
			return conn.WriteControl(websocket.CloseMessage, websocket.FormatCloseMessage(websocket.CloseNormalClosure, ""), time.Now().Add(time.Second))
		}
		if input.ID == "" || len(input.ID) > 256 {
			return errors.New("invalid id")
		}
		mu.Lock()
		abort, exists := active[input.ID]
		if input.Type == "cancel" {
			if exists {
				abort()
			}
			mu.Unlock()
			continue
		}
		if input.Type != "request" || exists {
			mu.Unlock()
			return errors.New("unexpected request")
		}
		if len(active) >= maxActive {
			mu.Unlock()
			if err := send(frame{Type: "error", ID: input.ID, Error: "busy"}); err != nil {
				return err
			}
			continue
		}
		requestCtx, stop := context.WithCancel(ctx)
		active[input.ID] = stop
		mu.Unlock()
		workers.Add(1)
		go func() {
			defer workers.Done()
			defer stop()
			err := forward(requestCtx, transport, input, send)
			mu.Lock()
			delete(active, input.ID)
			mu.Unlock()
			if err != nil && requestCtx.Err() == nil {
				send(frame{Type: "error", ID: input.ID, Error: "upstream_failed"})
			}
		}()
	}
}

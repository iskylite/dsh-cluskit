package main

import (
	"context"
	"errors"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"strconv"
	"strings"
	"time"
)

var errTarget = errors.New("unsupported relay target")

// IsGlobalUnicast also includes shared, reserved and documentation networks.
// Exclude special-purpose blocks conservatively, including transition prefixes.
// https://www.iana.org/assignments/iana-ipv4-special-registry/
// https://www.iana.org/assignments/iana-ipv6-special-registry/
var specialNetworks = []netip.Prefix{
	netip.MustParsePrefix("0.0.0.0/8"),
	netip.MustParsePrefix("100.64.0.0/10"),
	netip.MustParsePrefix("192.0.0.0/24"),
	netip.MustParsePrefix("192.0.2.0/24"),
	netip.MustParsePrefix("192.88.99.0/24"),
	netip.MustParsePrefix("198.18.0.0/15"),
	netip.MustParsePrefix("198.51.100.0/24"),
	netip.MustParsePrefix("203.0.113.0/24"),
	netip.MustParsePrefix("240.0.0.0/4"),
	netip.MustParsePrefix("2001::/23"),
	netip.MustParsePrefix("2001:db8::/32"),
	netip.MustParsePrefix("2002::/16"),
	netip.MustParsePrefix("3fff::/20"),
}

var ipv6Unicast = netip.MustParsePrefix("2000::/3")

func publicIP(ip netip.Addr) bool {
	ip = ip.Unmap()
	if !ip.IsGlobalUnicast() || ip.IsPrivate() || ip.Zone() != "" || (ip.Is6() && !ipv6Unicast.Contains(ip)) {
		return false
	}
	for _, network := range specialNetworks {
		if network.Contains(ip) {
			return false
		}
	}
	return true
}

func allowedURL(raw string) bool {
	u, err := url.Parse(raw)
	if err != nil || (u.Scheme != "https" && u.Scheme != "http") || u.User != nil ||
		u.Hostname() == "" || strings.Contains(raw, "#") || strings.Contains(u.Host, "%") || strings.HasSuffix(u.Host, ":") {
		return false
	}
	if p := u.Port(); p != "" {
		if n, err := strconv.ParseUint(p, 10, 16); err != nil || n == 0 {
			return false
		}
	}
	host := strings.TrimSuffix(strings.ToLower(u.Hostname()), ".")
	if ip, err := netip.ParseAddr(host); err == nil {
		return publicIP(ip)
	}
	return strings.Contains(host, ".") && !strings.HasSuffix(host, ".localhost") && !strings.HasSuffix(host, ".local")
}

type lookupFunc func(context.Context, string, string) ([]netip.Addr, error)
type dialFunc func(context.Context, string, string) (net.Conn, error)

// Resolve once per new connection. Check the whole answer before dialing any
// address, then use only numeric endpoints. TLS and HTTP keep the original host.
func publicDial(lookup lookupFunc, dial dialFunc) dialFunc {
	return func(ctx context.Context, network, address string) (net.Conn, error) {
		host, port, err := net.SplitHostPort(address)
		if err != nil {
			return nil, errTarget
		}
		ctx, cancel := context.WithTimeout(ctx, 20*time.Second)
		defer cancel()
		ips, err := lookup(ctx, "ip", host)
		if err != nil || len(ips) == 0 {
			return nil, errTarget
		}
		for _, ip := range ips {
			if !publicIP(ip) {
				return nil, errTarget
			}
		}
		for _, ip := range ips {
			attempt, stop := context.WithTimeout(ctx, 5*time.Second)
			var conn net.Conn
			conn, err = dial(attempt, network, net.JoinHostPort(ip.Unmap().String(), port))
			stop()
			if err == nil {
				return conn, nil
			}
			if ctx.Err() != nil {
				break
			}
		}
		return nil, err
	}
}

func publicTransport() *http.Transport {
	return &http.Transport{
		Proxy:                  nil,
		DialContext:            publicDial(net.DefaultResolver.LookupNetIP, (&net.Dialer{}).DialContext),
		ForceAttemptHTTP2:      true,
		TLSHandshakeTimeout:    10 * time.Second,
		IdleConnTimeout:        90 * time.Second,
		MaxIdleConns:           32,
		MaxResponseHeaderBytes: 48 << 10,
	}
}

func filteredHeaders(src http.Header, request bool) map[string]string {
	hop := make(map[string]bool)
	for _, line := range src.Values("Connection") {
		for _, name := range strings.Split(line, ",") {
			hop[strings.ToLower(strings.TrimSpace(name))] = true
		}
	}
	out := make(map[string]string)
	for name, values := range src {
		key := strings.ToLower(name)
		switch key {
		case "connection", "keep-alive", "upgrade", "te", "trailer", "transfer-encoding", "host",
			"cookie", "cookie2", "set-cookie", "set-cookie2", "forwarded", "x-real-ip", "x-ops-relay-ticket":
			continue
		}
		if hop[key] || strings.HasPrefix(key, "proxy-") || strings.HasPrefix(key, "x-forwarded-") || strings.HasPrefix(key, "sec-websocket-") {
			continue
		}
		// Let the transport generate the correct length and negotiate gzip.
		if request && (key == "accept-encoding" || key == "content-length" || key == "expect") {
			continue
		}
		out[key] = strings.Join(values, ", ")
	}
	return out
}

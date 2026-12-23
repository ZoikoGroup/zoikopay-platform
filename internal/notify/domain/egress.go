package domain

import (
	"errors"
	"fmt"
	"net/netip"
	"net/url"
	"slices"
	"strconv"
	"strings"
)

// Egress errors: the URL or a resolved address may not be called (04-07 §8, WH-INV-19; OPEN_QUESTIONS Q45 45.7).
var (
	ErrUnsafeURL     = errors.New("webhook URL is not allowed")
	ErrUnsafeAddress = errors.New("webhook address is not allowed")
)

// ReservedHostError: the host is a special-use or internal name (RFC 6761,
// RFC 6762, RFC 8375, RFC 7686). It is decided from the URL alone, before any
// DNS lookup, so it may be named to the merchant: it says nothing about what a
// name resolves to. Every other refusal keeps one generic public reason.
type ReservedHostError struct {
	Suffix string // the reserved name, for example "test" or "home.arpa"
	Exact  bool   // the host is the reserved name itself, not a name under it
}

func (e ReservedHostError) Error() string {
	return "special-use or internal host name (" + e.Suffix + ")"
}

// EgressPolicy decides which webhook URLs and addresses may be called. It is
// applied when an endpoint is saved and again before every attempt.
type EgressPolicy struct {
	// Ports allowed for https; empty means 443 only.
	Ports []uint16
	// AllowLocalHTTP is the local-only TEST flag (45.7): http:// or https:// to
	// localhost, 127.0.0.1 or [::1], connecting to loopback only. Off by default;
	// the application refuses it outside TEST.
	AllowLocalHTTP bool
}

// Target is a URL that passed the policy.
type Target struct {
	URL   string // normalized: scheme and host lower case, no fragment
	Host  string // DNS name (or the loopback literal of a local target)
	Port  uint16
	Local bool // a local TEST target: only loopback addresses are allowed
}

const maxURLLen = 2048

// localHosts are the only hosts of a local TEST target.
var localHosts = []string{"localhost", "127.0.0.1", "::1"}

// blockedSuffixes are special-use and internal names (RFC 6761, RFC 6762, RFC 8375, RFC 7686).
var blockedSuffixes = []string{"localhost", "local", "localdomain", "internal", "intranet", "lan", "home.arpa", "arpa",
	"onion", "test", "invalid", "example"}

// CheckURL returns the target of raw, or ErrUnsafeURL.
func (p EgressPolicy) CheckURL(raw string) (Target, error) {
	bad := func(why string) (Target, error) { return Target{}, fmt.Errorf("%w: %s", ErrUnsafeURL, why) }
	if len(raw) == 0 || len(raw) > maxURLLen {
		return bad("length")
	}
	for _, r := range raw {
		if r <= 0x20 || r >= 0x7f {
			return bad("only printable ASCII is allowed (use punycode for international names)")
		}
	}
	u, err := url.Parse(raw)
	if err != nil || !u.IsAbs() || u.Opaque != "" || u.Host == "" {
		return bad("not an absolute URL")
	}
	if u.User != nil {
		return bad("user name or password in the URL")
	}
	if u.Fragment != "" || strings.Contains(raw, "#") {
		return bad("fragment")
	}
	scheme := strings.ToLower(u.Scheme)
	host := strings.TrimSuffix(strings.ToLower(u.Hostname()), ".")

	if p.AllowLocalHTTP && slices.Contains(localHosts, host) && (scheme == "http" || scheme == "https") {
		port, err := portOf(u.Port(), scheme)
		if err != nil {
			return bad(err.Error())
		}
		return Target{URL: normalize(u, scheme), Host: host, Port: port, Local: true}, nil
	}
	if scheme != "https" {
		return bad("https only")
	}
	port, err := portOf(u.Port(), scheme)
	if err != nil {
		return bad(err.Error())
	}
	allowed := p.Ports
	if len(allowed) == 0 {
		allowed = []uint16{443}
	}
	if !slices.Contains(allowed, port) {
		return bad("port " + strconv.Itoa(int(port)) + " is not allowed")
	}
	if err := checkHostName(host); err != nil {
		return Target{}, fmt.Errorf("%w: %w", ErrUnsafeURL, err)
	}
	return Target{URL: normalize(u, scheme), Host: host, Port: port}, nil
}

func portOf(s, scheme string) (uint16, error) {
	if s == "" {
		if scheme == "http" {
			return 80, nil
		}
		return 443, nil
	}
	n, err := strconv.ParseUint(s, 10, 16)
	if err != nil || n == 0 {
		return 0, errors.New("invalid port")
	}
	return uint16(n), nil
}

func normalize(u *url.URL, scheme string) string {
	c := *u
	c.Scheme = scheme
	c.Host = strings.ToLower(c.Host)
	c.Fragment, c.RawFragment = "", ""
	return c.String()
}

// checkHostName refuses IP literals, numeric hosts (including forms such as
// 2130706433, 0x7f.1 or 0177.0.0.1 that some resolvers read as addresses),
// single-label and special-use names, and malformed labels.
func checkHostName(host string) error {
	if host == "" || len(host) > 253 {
		return errors.New("host name length")
	}
	if strings.ContainsAny(host, ":[]%") {
		return errors.New("IP literals are not allowed")
	}
	if _, err := netip.ParseAddr(host); err == nil {
		return errors.New("IP literals are not allowed")
	}
	labels := strings.Split(host, ".")
	if len(labels) < 2 {
		return errors.New("single-label host names are not allowed")
	}
	for _, l := range labels {
		if len(l) == 0 || len(l) > 63 || l[0] == '-' || l[len(l)-1] == '-' {
			return errors.New("malformed host name")
		}
		for _, c := range l {
			if !hostChar(c) {
				return errors.New("malformed host name")
			}
		}
	}
	last := labels[len(labels)-1]
	if strings.HasPrefix(last, "0x") || strings.Trim(last, "0123456789") == "" {
		return errors.New("numeric host names are not allowed")
	}
	for _, s := range blockedSuffixes {
		if host == s || strings.HasSuffix(host, "."+s) {
			return ReservedHostError{Suffix: s, Exact: host == s}
		}
	}
	return nil
}

// hostChar: lower-case letters, digits and hyphens only (LDH; punycode for international names).
func hostChar(c rune) bool { return c >= 'a' && c <= 'z' || c >= '0' && c <= '9' || c == '-' }

func mustPrefixes(list ...string) []netip.Prefix {
	out := make([]netip.Prefix, len(list))
	for i, s := range list {
		out[i] = netip.MustParsePrefix(s)
	}
	return out
}

// Blocked ranges (04-07 §8): loopback, private, shared, link-local (including
// cloud metadata at 169.254.169.254), documentation, benchmarking, relay,
// multicast and reserved addresses. Cloud metadata services elsewhere sit in
// those ranges too (AWS fd00:ec2::254, Alibaba 100.100.100.200, Oracle
// 192.0.0.192), except the ones listed in metadataV4.
var (
	blockedV4 = mustPrefixes("0.0.0.0/8", "10.0.0.0/8", "100.64.0.0/10", "127.0.0.0/8", "169.254.0.0/16", "172.16.0.0/12",
		"192.0.0.0/24", "192.0.2.0/24", "192.88.99.0/24", "192.168.0.0/16", "198.18.0.0/15", "198.51.100.0/24",
		"203.0.113.0/24", "224.0.0.0/4", "240.0.0.0/4")
	blockedV6 = mustPrefixes("::/96", "64:ff9b:1::/48", "100::/64", "2001::/23", "2001:db8::/32", "fc00::/7",
		"fe80::/10", "fec0::/10", "ff00::/8")
	// metadataV4: cloud platform services on public addresses (WH-INV-19):
	// Azure's WireServer and host agent at 168.63.129.16.
	metadataV4 = mustPrefixes("168.63.129.16/32")
	nat64      = netip.MustParsePrefix("64:ff9b::/96")
	sixTo4     = netip.MustParsePrefix("2002::/16")
)

// CheckAddress reports whether a resolved address may be connected to for t.
// A local TEST target accepts loopback only; every other target accepts
// public unicast only. IPv4-mapped, NAT64 (64:ff9b::/96) and 6to4 addresses
// are judged by the IPv4 address they carry.
func CheckAddress(t Target, a netip.Addr) error {
	if !a.IsValid() {
		return fmt.Errorf("%w: invalid", ErrUnsafeAddress)
	}
	if t.Local {
		if a.Unmap().IsLoopback() && a.Zone() == "" {
			return nil
		}
		return fmt.Errorf("%w: a local target must resolve to loopback", ErrUnsafeAddress)
	}
	if why, blocked := BlockedAddress(a); blocked {
		return fmt.Errorf("%w: %s (%s)", ErrUnsafeAddress, a, why)
	}
	return nil
}

// BlockedAddress returns why a is not a public unicast address.
func BlockedAddress(a netip.Addr) (string, bool) {
	if a.Zone() != "" {
		return "scoped address", true
	}
	a = a.Unmap()
	if a.Is6() {
		b := a.As16()
		switch {
		case nat64.Contains(a):
			return blockedReason(netip.AddrFrom4([4]byte{b[12], b[13], b[14], b[15]}), "NAT64 to ")
		case sixTo4.Contains(a):
			return blockedReason(netip.AddrFrom4([4]byte{b[2], b[3], b[4], b[5]}), "6to4 of ")
		}
	}
	return blockedReason(a, "")
}

func blockedReason(a netip.Addr, via string) (string, bool) {
	switch {
	case a.IsUnspecified():
		return via + "unspecified", true
	case a.IsLoopback():
		return via + "loopback", true
	case a.IsPrivate():
		return via + "private", true
	case a.IsLinkLocalUnicast(), a.IsLinkLocalMulticast(), a.IsInterfaceLocalMulticast():
		return via + "link-local", true
	case a.IsMulticast():
		return via + "multicast", true
	case !a.IsGlobalUnicast():
		return via + "not global unicast", true
	}
	list := blockedV6
	if a.Is4() {
		for _, p := range metadataV4 {
			if p.Contains(a) {
				return via + "cloud metadata service " + p.String(), true
			}
		}
		list = blockedV4
	}
	for _, p := range list {
		if p.Contains(a) {
			return via + "reserved range " + p.String(), true
		}
	}
	return "", false
}

package domain

import (
	"errors"
	"net/netip"
	"testing"
)

func TestCheckURL(t *testing.T) {
	p := EgressPolicy{}
	ok := map[string]Target{
		"https://hooks.shop.example.com/zoiko":     {URL: "https://hooks.shop.example.com/zoiko", Host: "hooks.shop.example.com", Port: 443},
		"HTTPS://Hooks.Shop.Example.COM/Path?q=1":  {URL: "https://hooks.shop.example.com/Path?q=1", Host: "hooks.shop.example.com", Port: 443},
		"https://xn--bcher-kva.example.com/hook":   {URL: "https://xn--bcher-kva.example.com/hook", Host: "xn--bcher-kva.example.com", Port: 443},
		"https://hooks.shop.example.com.:443/hook": {URL: "https://hooks.shop.example.com.:443/hook", Host: "hooks.shop.example.com", Port: 443},
	}
	for raw, want := range ok {
		got, err := p.CheckURL(raw)
		if err != nil || got != want {
			t.Errorf("%s: %+v, %v", raw, got, err)
		}
	}
	refused := []string{
		"", "hooks.shop.example.com/zoiko", "//hooks.shop.example.com", "mailto:ops@shop.example.com",
		"http://hooks.shop.example.com/zoiko",              // https only
		"ftp://hooks.shop.example.com/",                    // scheme
		"https://user:pass@hooks.shop.example.com/",        // userinfo
		"https://hooks.shop.example.com@evil.example.org/", // userinfo trick
		"https://hooks.shop.example.com/#frag",
		"https://hooks.shop.example.com:8443/", // port not allowed
		"https://hooks.shop.example.com:0/",
		"https://hooks.shop.example.com:99999/",
		"https://bücher.example.com/", // must be punycode
		"https://hooks.shop.example.com/a b",
		"https://127.0.0.1/", "https://10.0.0.5/hook", "https://169.254.169.254/latest/meta-data/",
		"https://[::1]/", "https://[fd00::1]/", "https://[::ffff:127.0.0.1]/", "https://[fe80::1%25eth0]/",
		"https://2130706433/", "https://0x7f000001/", "https://0177.0.0.1/", "https://127.1/", "https://0x7f.1/",
		"https://1.2.3.4.5/",
		"https://localhost/", "https://localhost./", "https://app.localhost/", "https://printer.local/",
		"https://metadata.google.internal/", "https://router.home.arpa/", "https://1.0.0.127.in-addr.arpa/",
		"https://hidden.onion/", "https://shop.test/", "https://shop.invalid/", "https://shop.example/",
		"https://intranet/", "https://-bad-.example.com/", "https://a..example.com/", "https://under_score.example.com/",
	}
	for _, raw := range refused {
		if _, err := p.CheckURL(raw); !errors.Is(err, ErrUnsafeURL) {
			t.Errorf("%q was accepted: %v", raw, err)
		}
	}
}

// A reserved name is refused before any lookup and says which name it was, so
// the merchant can be told; every other refusal carries no such detail.
func TestReservedHostNamesAreNamed(t *testing.T) {
	p := EgressPolicy{}
	reserved := map[string]ReservedHostError{
		"https://shop.example.test/hook":    {Suffix: "test"},
		"https://shop.example/hook":         {Suffix: "example"},
		"https://printer.local/":            {Suffix: "local"},
		"https://metadata.google.internal/": {Suffix: "internal"},
		"https://router.home.arpa/":         {Suffix: "home.arpa"},
		"https://home.arpa/":                {Suffix: "home.arpa", Exact: true},
		"https://hidden.onion/":             {Suffix: "onion"},
	}
	for raw, want := range reserved {
		_, err := p.CheckURL(raw)
		var got ReservedHostError
		if !errors.Is(err, ErrUnsafeURL) || !errors.As(err, &got) || got != want {
			t.Errorf("%s: %v (%+v); want %+v", raw, err, got, want)
		}
	}
	for _, raw := range []string{"http://shop.example.com/", "https://10.0.0.5/", "https://intranet/", "https://2130706433/", "https://shop.example.com:8443/"} {
		var got ReservedHostError
		if _, err := p.CheckURL(raw); !errors.Is(err, ErrUnsafeURL) || errors.As(err, &got) {
			t.Errorf("%s: %v; want a refusal that names no reserved host", raw, err)
		}
	}
}

func TestCheckURLPortsAndLocalFlag(t *testing.T) {
	if _, err := (EgressPolicy{Ports: []uint16{443, 8443}}).CheckURL("https://hooks.shop.example.com:8443/"); err != nil {
		t.Fatalf("allowlisted port: %v", err)
	}
	for _, raw := range []string{"http://localhost:4242/webhooks", "http://127.0.0.1:4242/", "http://[::1]:4242/", "https://localhost/"} {
		if _, err := (EgressPolicy{}).CheckURL(raw); !errors.Is(err, ErrUnsafeURL) {
			t.Errorf("%s accepted without the local TEST flag (45.7)", raw)
		}
		got, err := (EgressPolicy{AllowLocalHTTP: true}).CheckURL(raw)
		if err != nil || !got.Local {
			t.Errorf("%s with the flag: %+v, %v", raw, got, err)
		}
	}
	// The flag opens only the three local hosts, never other http or private hosts.
	for _, raw := range []string{"http://hooks.shop.example.com/", "http://10.0.0.5/", "http://localhost.evil.example.com/", "https://127.0.0.2/"} {
		if _, err := (EgressPolicy{AllowLocalHTTP: true}).CheckURL(raw); !errors.Is(err, ErrUnsafeURL) {
			t.Errorf("%s accepted with the flag", raw)
		}
	}
}

// TestBlockedAddresses is the full 04-07 §8 table (OPEN_QUESTIONS Q45 45.7).
func TestBlockedAddresses(t *testing.T) {
	blocked := []string{
		// IPv4
		"0.0.0.0", "0.1.2.3", "10.0.0.1", "10.255.255.255", "100.64.0.1", "100.127.255.254", "127.0.0.1", "127.255.255.254",
		"169.254.0.1", "169.254.169.254", "172.16.0.1", "172.31.255.254", "192.0.0.8", "192.0.2.1", "192.88.99.1",
		"192.168.0.1", "192.168.255.254", "198.18.0.1", "198.19.255.254", "198.51.100.7", "203.0.113.9",
		"224.0.0.1", "239.255.255.250", "240.0.0.1", "255.255.255.255",
		// IPv6
		"::", "::1", "::127.0.0.1", "100::1", "2001::1", "2001:0:4136:e378:8000:63bf:3fff:fdd2", "2001:db8::1",
		"fc00::1", "fd12:3456:789a::1", "fe80::1", "febf::1", "fec0::1", "ff02::1", "ff05::1:3", "64:ff9b:1::a00:1",
		// IPv4 carried in IPv6
		"::ffff:127.0.0.1", "::ffff:10.0.0.1", "::ffff:169.254.169.254", "64:ff9b::a9fe:a9fe", "64:ff9b::7f00:1",
		"2002:a00:1::1", "2002:7f00:1::1", "2002:a9fe:a9fe::",
		// scoped
		"fe80::1%eth0",
	}
	for _, s := range blocked {
		a := netip.MustParseAddr(s)
		if why, ok := BlockedAddress(a); !ok {
			t.Errorf("%s is not blocked", s)
		} else if why == "" {
			t.Errorf("%s: no reason", s)
		}
		if err := CheckAddress(Target{Host: "hooks.shop.example.com"}, a); !errors.Is(err, ErrUnsafeAddress) {
			t.Errorf("%s accepted for a public target", s)
		}
	}
	public := []string{"93.184.215.14", "8.8.8.8", "1.1.1.1", "100.63.255.255", "100.128.0.1", "172.15.255.255", "172.32.0.1",
		"192.0.1.1", "192.88.98.1", "198.17.255.255", "198.20.0.1", "223.255.255.254",
		"2606:4700:4700::1111", "2a00:1450:4009:81f::200e", "::ffff:93.184.215.14", "64:ff9b::5db8:d70e", "2002:5db8:d70e::1"}
	for _, s := range public {
		a := netip.MustParseAddr(s)
		if why, ok := BlockedAddress(a); ok {
			t.Errorf("%s blocked: %s", s, why)
		}
		if err := CheckAddress(Target{Host: "hooks.shop.example.com"}, a); err != nil {
			t.Errorf("%s: %v", s, err)
		}
	}
}

// TestCloudMetadataAddresses: every major cloud's metadata service is refused
// (WH-INV-19), including Azure's on a public address and the IPv4 forms
// carried in IPv6; its neighbors stay public.
func TestCloudMetadataAddresses(t *testing.T) {
	metadata := map[string]string{
		"169.254.169.254":        "AWS, GCP, Azure, DigitalOcean, OpenStack",
		"fd00:ec2::254":          "AWS (IPv6)",
		"168.63.129.16":          "Azure WireServer",
		"100.100.100.200":        "Alibaba Cloud",
		"192.0.0.192":            "Oracle Cloud",
		"169.254.0.23":           "Tencent Cloud",
		"::ffff:168.63.129.16":   "Azure WireServer, IPv4-mapped",
		"64:ff9b::a83f:8110":     "Azure WireServer, NAT64",
		"2002:a83f:8110::1":      "Azure WireServer, 6to4",
		"::ffff:100.100.100.200": "Alibaba Cloud, IPv4-mapped",
	}
	for s, who := range metadata {
		a := netip.MustParseAddr(s)
		if _, ok := BlockedAddress(a); !ok {
			t.Errorf("%s (%s) is not blocked", s, who)
		}
		if err := CheckAddress(Target{Host: "hooks.shop.example.com"}, a); !errors.Is(err, ErrUnsafeAddress) {
			t.Errorf("%s (%s) accepted for a public target", s, who)
		}
	}
	if why, _ := BlockedAddress(netip.MustParseAddr("168.63.129.16")); why != "cloud metadata service 168.63.129.16/32" {
		t.Errorf("168.63.129.16: reason %q", why)
	}
	for _, s := range []string{"168.63.129.15", "168.63.129.17", "168.63.128.16"} {
		if why, ok := BlockedAddress(netip.MustParseAddr(s)); ok {
			t.Errorf("%s blocked: %s", s, why)
		}
	}
}

func TestLocalTargetAcceptsLoopbackOnly(t *testing.T) {
	local := Target{Host: "localhost", Local: true}
	for _, s := range []string{"127.0.0.1", "127.0.0.53", "::1", "::ffff:127.0.0.1"} {
		if err := CheckAddress(local, netip.MustParseAddr(s)); err != nil {
			t.Errorf("%s: %v", s, err)
		}
	}
	for _, s := range []string{"10.0.0.1", "169.254.169.254", "93.184.215.14", "fe80::1"} {
		if err := CheckAddress(local, netip.MustParseAddr(s)); !errors.Is(err, ErrUnsafeAddress) {
			t.Errorf("%s accepted for a local target", s)
		}
	}
	if err := CheckAddress(local, netip.Addr{}); !errors.Is(err, ErrUnsafeAddress) {
		t.Error("invalid address accepted")
	}
}

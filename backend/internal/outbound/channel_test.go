package outbound

import (
	"context"
	"net/http"
	"net/http/httptest"
	"net/url"
	"testing"
	"time"
)

func TestDesktopChannelProxyResolution(t *testing.T) {
	connected := make(chan string, 1)
	proxy := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodConnect {
			t.Errorf("unexpected method %q", r.Method)
		}
		connected <- r.Host
		w.WriteHeader(http.StatusBadGateway)
	}))
	defer proxy.Close()
	t.Setenv("HTTPS_PROXY", proxy.URL)
	t.Setenv("NO_PROXY", "excluded.invalid")
	const base = "https://model.invalid/v1"
	route, err := DesktopChannelRoute(base)
	if err != nil || !route.Active() || route.Local() {
		t.Fatalf("expected system proxy: %v", err)
	}
	if resp, err := route.Client(3 * time.Second).Get(base + "/models"); err == nil {
		resp.Body.Close()
		t.Fatal("expected test proxy rejection")
	}
	select {
	case host := <-connected:
		if host != "model.invalid:443" {
			t.Fatalf("proxy target %s", host)
		}
	default:
		t.Fatal("proxy did not receive the model hostname")
	}
	for _, raw := range []string{"https://excluded.invalid", "https://169.254.169.254", "http://model.invalid", "http://[::]", "http://[fe80::1]"} {
		if got, err := DesktopChannelRoute(raw); got.Active() || err != nil {
			t.Errorf("unexpected proxy choice for %q: %v", raw, err)
		}
	}
}

func TestDesktopChannelLocalScope(t *testing.T) {
	for _, raw := range []string{"http://localhost:11434", "http://192.168.1.9:8080", "http://[::1]:9090", "https://gpu.local", "https://gpu.lan"} {
		route, err := DesktopChannelRoute(raw)
		if err != nil || !route.Local() {
			t.Fatalf("expected local route for %q: %v", raw, err)
		}
		other, _ := url.Parse("http://localhost:8081/models")
		if ChannelRouteFor(route.Bind(context.Background()), other).Active() {
			t.Fatal("route leaked to another origin")
		}
	}
}

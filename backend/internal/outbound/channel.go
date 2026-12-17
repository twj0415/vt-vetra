package outbound

import (
	"context"
	"errors"
	"net"
	"net/http"
	"net/url"
	"strings"
	"time"

	"infinite-canvas/backend/internal/desktopnet"
)

// ChannelRoute is constructed by the workspace after checking the channel.
// Never deserialize a route from a task, plugin or upstream response.
type ChannelRoute struct {
	base  *url.URL
	local bool
}

type channelRouteKey struct{}

func (r ChannelRoute) Active() bool { return r.base != nil }

func (r ChannelRoute) Local() bool { return r.local }

func (r ChannelRoute) Bind(ctx context.Context) context.Context {
	if r.base == nil {
		return ctx
	}
	return context.WithValue(ctx, channelRouteKey{}, r)
}

func (r ChannelRoute) Matches(u *url.URL) bool {
	return r.base != nil && u != nil && u.User == nil && u.Fragment == "" &&
		u.Scheme == r.base.Scheme && strings.EqualFold(u.Host, r.base.Host)
}

func ChannelRouteFor(ctx context.Context, u *url.URL) ChannelRoute {
	r, _ := ctx.Value(channelRouteKey{}).(ChannelRoute)
	if r.Matches(u) {
		return r
	}
	return ChannelRoute{}
}

func IsLocalChannel(u *url.URL) bool {
	if u == nil {
		return false
	}
	host := normalizeOutboundHost(u.Hostname())
	if ip := net.ParseIP(host); ip != nil {
		return localUpstreamIP(ip)
	}
	return host == "localhost" || strings.HasSuffix(host, ".local") || strings.HasSuffix(host, ".lan") || strings.HasSuffix(host, ".home.arpa")
}

// Local services connect directly. Only public HTTPS names can use proxy DNS.
func DesktopChannelRoute(raw string) (ChannelRoute, error) {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || u.Hostname() == "" || u.User != nil || u.Fragment != "" || u.RawQuery != "" || u.ForceQuery || (u.Scheme != "https" && u.Scheme != "http") {
		return ChannelRoute{}, BadAuthRequest("请填写完整的 HTTP 或 HTTPS 模型服务地址")
	}
	if IsLocalChannel(u) {
		return ChannelRoute{base: u, local: true}, nil
	}
	host := normalizeOutboundHost(u.Hostname())
	if u.Scheme != "https" || strings.HasSuffix(host, ".localhost") || net.ParseIP(host) != nil || !strings.Contains(host, ".") || strings.ContainsAny(host, ":%") {
		return ChannelRoute{}, nil
	}
	last := host[strings.LastIndexByte(host, '.')+1:]
	if last == "" || last[0] < 'a' || last[0] > 'z' {
		return ChannelRoute{}, nil
	}
	proxy, err := desktopnet.Proxy(&http.Request{URL: u})
	if err != nil {
		return ChannelRoute{}, BadAuthRequest("系统代理配置无效，请检查代理地址")
	}
	if proxy == nil {
		return ChannelRoute{}, nil
	}
	return ChannelRoute{base: u}, nil
}

func resolveLocalChannel(ctx context.Context, host string) ([]net.IP, error) {
	host = normalizeOutboundHost(host)
	if host == "localhost" {
		return []net.IP{net.IPv4(127, 0, 0, 1), net.IPv6loopback}, nil
	}
	addresses, err := resolveOutboundHostWithPolicy(ctx, host, true)
	if err != nil {
		return nil, err
	}
	if !addressesAllowLocalHTTP(addresses, true) {
		return nil, BadAuthRequest("本地模型服务解析到了非本地地址，请检查 DNS 或使用局域网 IP")
	}
	return addresses, nil
}

var localChannelTransport = newTransport(resolveLocalChannel, nil)

var errChannelProxy = errors.New("模型服务代理不可用，请检查系统代理后重试")

var proxyChannelTransport = func() *http.Transport {
	t := newOutboundTransport(resolveOutboundHost)
	t.Proxy = func(req *http.Request) (*url.URL, error) {
		proxy, err := desktopnet.Proxy(req)
		if err != nil || proxy == nil {
			return nil, errChannelProxy
		}
		return proxy, nil
	}
	return t
}()

func (r ChannelRoute) Client(timeout time.Duration) *http.Client {
	if r.base == nil {
		return OutboundHTTPClient(timeout)
	}
	transport := proxyChannelTransport
	if r.local {
		transport = localChannelTransport
	}
	return &http.Client{Timeout: timeout, Transport: transport, CheckRedirect: func(*http.Request, []*http.Request) error {
		return http.ErrUseLastResponse
	}}
}

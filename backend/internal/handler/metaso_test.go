package handler

import (
	"net/url"
	"testing"
)

func TestMetasoRelayKeepsVideoRoutesWithoutAccountPanelRoutes(t *testing.T) {
	for _, check := range []struct {
		method, address string
		allowed         bool
	}{
		{"POST", "https://metaso.cn/api/minimax/v2/video_generation", true},
		{"GET", "https://metaso.cn/api/minimax/v2/query/video_generation/123", true},
		{"GET", "https://metaso.cn/api/h3/prices", false},
		{"GET", "https://metaso.cn/api/minimax/v2/credits/balance", false},
		{"GET", "https://metaso.cn/api/minimax/v2/query/video_generation/123/usage", false},
		{"GET", "https://metaso.cn/api/minimax/v2/query/video_generation?page_num=2&page_size=20&filter.status=running", false},
		{"GET", "https://metaso.cn/api/minimax/v2/query/video_generation?filter.task_ids=123,,456", false},
		{"GET", "https://metaso.cn/api/minimax/v2/query/video_generation?filter.task_type=other", false},
		{"POST", "https://metaso.cn/api/minimax/v2/credits/estimate", false},
		{"GET", "https://other.example/api/minimax/v2/credits/balance", false},
		{"GET", "https://metaso.cn/api/minimax/v2/credits/transactions?page_size=101", false},
		{"GET", "https://metaso.cn/api/minimax/v2/credits/transactions?filter.status=running", false},
		{"GET", "https://metaso.cn/api/minimax/v2/credits/balance?unknown=1", false},
		{"DELETE", "https://metaso.cn/api/minimax/v2/query/video_generation/123/usage", false},
	} {
		target, err := url.Parse(check.address)
		if err != nil {
			t.Fatal(err)
		}
		if err := authorizeCustomRelay(check.method, target, "openai", "application/json"); (err == nil) != check.allowed {
			t.Errorf("%s %s: %v", check.method, check.address, err)
		}
	}
}

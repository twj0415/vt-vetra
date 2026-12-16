package canvasdocument

import "testing"

func TestUnifiedWorkspaceAllowsPublishedNodesAndPreservesHistoricalNodes(t *testing.T) {
	before := []byte(`{"nodes":[{"id":"legacy","type":"script"}]}`)
	after := []byte(`{"nodes":[{"id":"legacy","type":"script","content":"updated"},{"id":"image","type":"image"},{"id":"director","type":"director"},{"id":"folder","type":"frame","metadata":{"folder":{}}},{"id":"references","type":"frame","metadata":{"workflowKind":"reference_set"}},{"id":"storyboard","type":"frame","metadata":{"workflowKind":"storyboard"}}]}`)
	if err := Validate(before, after); err != nil {
		t.Fatal(err)
	}
}

func TestUnifiedWorkspaceStillRejectsUnreleasedNodeCreation(t *testing.T) {
	for _, raw := range []string{`{"nodes":[{"id":"new","type":"script"}]}`, `{"nodes":[{"id":"new","type":"media-conversion"}]}`, `{"nodes":[{"id":"new","type":"frame"}]}`} {
		if err := Validate(nil, []byte(raw)); err == nil {
			t.Fatalf("unreleased node accepted: %s", raw)
		}
	}
}

func TestPlainGroupNeedsMembersInTheSavedDocument(t *testing.T) {
	before := []byte(`{"nodes":[{"id":"a","type":"image"}]}`)
	group := `{"id":"g","type":"frame","metadata":{"frame":{"collapsed":false,"expandedWidth":960,"expandedHeight":600}}}`
	if err := Validate(before, []byte(`{"nodes":[`+group+`,{"id":"a","type":"image","parentId":"g"},{"id":"b","type":"text","parentId":"g"}]}`)); err != nil {
		t.Fatal(err)
	}
	for _, raw := range []string{
		`{"nodes":[` + group + `]}`,
		`{"nodes":[` + group + `,{"id":"a","type":"image","parentId":"other"}]}`,
		`{"nodes":[{"id":"g","type":"frame","metadata":{"workflowKind":"other","frame":{}}},{"id":"a","type":"image","parentId":"g"}]}`,
	} {
		if err := Validate(before, []byte(raw)); err == nil {
			t.Fatalf("accepted standalone or unsupported frame: %s", raw)
		}
	}
}

func TestNodesRejectsAmbiguousTaskTargets(t *testing.T) {
	for _, raw := range []string{`null`, `[]`, `{"nodes":{}}`, `{"nodes":[null]}`, `{"nodes":[{"id":" "}]}`, `{"nodes":[{"id":"same"},{"id":"same"}]}`} {
		if _, err := Nodes([]byte(raw)); err == nil {
			t.Fatalf("ambiguous document accepted: %s", raw)
		}
	}
}

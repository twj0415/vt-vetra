package contextcontract

import "testing"

func TestBindVideoSelectionPreservesFrameIdentity(t *testing.T) {
	options := map[string]string{"videoIntent": `{"videoMode":"image_to_video","videoStartFrameNodeId":"a","videoEndFrameNodeId":"b"}`}
	e := Envelope{Input: Input{Kind: "video", Preferences: Preferences{Options: options}, Media: []MediaRef{{ResourceID: "file-a", AssetID: "a"}, {ResourceID: "b"}}}}
	result := Result{Status: "ready", References: []Reference{{ResourceID: "b", Role: "identity"}, {ResourceID: "file-a", Role: "composition"}}}
	if err := e.BindVideoSelection(&result); err != nil || result.References[0].ResourceID != "file-a" || result.References[0].Role != "first-frame" || result.References[1].Role != "last-frame" {
		t.Fatal(err, result.References)
	}
	options["videoIntent"] = `{"videoMode":"reference_to_video"}`
	if err := e.BindVideoSelection(&result); err != nil || result.References[0].Role != "composition" || result.References[1].Role != "composition" {
		t.Fatal(err, result.References)
	}
	if err := e.BindVideoSelection(&Result{Status: "ready", References: result.References[:1]}); err == nil {
		t.Fatal("accepted an omitted reference")
	}
	for _, raw := range []string{`{"videoMode":"text_to_video"}`, `{"videoMode":"image_to_video","videoStartFrameNodeId":"missing","videoEndFrameNodeId":"b"}`} {
		options["videoIntent"] = raw
		if err := e.BindVideoSelection(&result); err == nil {
			t.Fatal("accepted mismatched media", raw)
		}
	}
}

package modelcatalog

import "testing"

func TestVideoModeChecksBoundImages(t *testing.T) {
	profile := &VideoCapabilityConfig{References: VideoReferenceConfig{MaxImages: 9}, MaxReferenceFiles: 2}
	metadata := map[string]any{"videoStartFrameNodeId": "b", "videoEndFrameNodeId": "a"}
	input := TaskInput{Metadata: metadata, ReferenceImages: []MediaRef{{ID: "a"}, {ID: "b"}}}
	check := func(mode string, valid bool) {
		t.Helper()
		if err := validateVideoMode(profile, input, mode, mode); (err == nil) != valid {
			t.Fatalf("%s valid=%v err=%v", mode, valid, err)
		}
	}
	check("image_to_video", true)
	check("text_to_video", false)
	check("reference_to_video", false)
	metadata["videoStartFrameNodeId"] = "missing"
	check("image_to_video", false)
	metadata["videoStartFrameNodeId"] = "b"
	profile.EndFrame = new(bool)
	check("image_to_video", false)
	input.Metadata = nil
	check("reference_to_video", true)
	input.ReferenceVideos = []MediaRef{{ID: "v"}}
	check("reference_to_video", false)
}

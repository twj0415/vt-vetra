package generation

import (
	"testing"

	"infinite-canvas/backend/internal/modelcatalog"
)

func TestAudioChannelSettings(t *testing.T) {
	limits := &modelcatalog.AudioCapabilityConfig{Voices: []string{"nova"}, Formats: []string{"wav"}, SpeedMin: 0.8, SpeedMax: 1.2}
	config := Config{Model: "tts-1", AudioVoice: "nova", AudioFormat: "wav", AudioSpeed: "1.2", CapabilityConfig: &ModelCapabilityConfig{Audio: limits}}
	if err := validateAudioSettings(Input{Config: config}); err != nil {
		t.Fatal(err)
	}
	for _, change := range []func(*Config){
		func(c *Config) { c.AudioVoice = "alloy" },
		func(c *Config) { c.AudioFormat = "mp3" },
		func(c *Config) { c.AudioSpeed = "1.3" },
		func(c *Config) { c.AudioInstructions = "慢读" },
	} {
		other := config
		change(&other)
		if validateAudioSettings(Input{Config: other}) == nil {
			t.Fatal("accepted disabled channel option")
		}
	}
}

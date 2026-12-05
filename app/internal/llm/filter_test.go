package llm

import (
	"strings"
	"testing"
)

func TestIsChatModelDropsGenerators(t *testing.T) {
	generators := []string{
		"dall-e-3", "gpt-image-1", "imagen-3.0-generate-002",
		"gemini-2.5-flash-image", "gemini-2.5-flash-image-preview",
		"stable-diffusion-xl-1024-v1-0", "sd3.5-large", "flux-1.1-pro",
		"midjourney-v6", "ideogram-v2", "recraft-v3", "seedream-3.0",
		"cogview-4", "kandinsky-3.1",
		"sora-2", "veo-3.0-generate-preview", "kling-v2", "runway-gen4", "hailuo-02",
		"whisper-1", "tts-1", "gpt-4o-mini-tts", "lyria-002",
		"text-embedding-3-small", "bge-large-zh", "gte-large", "bge-reranker-v2-m3",
		"omni-moderation-latest",
	}
	for _, id := range generators {
		if IsChatModel(id) {
			t.Errorf("%q 应被过滤", id)
		}
	}

	chats := []string{
		"gpt-4o", "gpt-4o-mini", "o4-mini", "claude-sonnet-4-5", "claude-opus-4-1",
		"deepseek-chat", "deepseek-reasoner", "gemini-2.5-pro", "gemini-2.5-flash",
		"qwen2.5-vl-72b-instruct", "qwen-max", "moonshot-v1-128k", "glm-4.6",
		"grok-4", "mistral-large-latest", "llama-3.3-70b-instruct",
	}
	for _, id := range chats {
		if !IsChatModel(id) {
			t.Errorf("%q 不该被过滤", id)
		}
	}
}

func TestFilterChatModelsKeepsOrder(t *testing.T) {
	got := FilterChatModels([]string{"dall-e-3", "gpt-4o", "whisper-1", "claude-sonnet-4-5"})
	if strings.Join(got, ",") != "gpt-4o,claude-sonnet-4-5" {
		t.Errorf("got %v", got)
	}
}

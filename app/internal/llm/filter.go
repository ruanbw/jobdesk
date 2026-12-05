package llm

import "regexp"

// 生图 / 生视频 / 语音 / 向量 / 审核一类的模型不能用于对话补全，
// 拉列表时直接丢掉，免得用户在下拉里选到一个压根不会回文本的模型。
var excluded = []*regexp.Regexp{
	// 生图
	regexp.MustCompile(`(?i)dall-?e`),
	regexp.MustCompile(`(?i)gpt-image`),
	regexp.MustCompile(`(?i)\bimagen`),
	regexp.MustCompile(`(?i)stable-?diffusion`),
	regexp.MustCompile(`(?i)\bsdxl\b`),
	regexp.MustCompile(`(?i)\bsd-?3(\.\d)?\b`),
	regexp.MustCompile(`(?i)\bflux[\w.-]*`),
	regexp.MustCompile(`(?i)midjourney`),
	regexp.MustCompile(`(?i)ideogram`),
	regexp.MustCompile(`(?i)recraft`),
	regexp.MustCompile(`(?i)kandinsky`),
	regexp.MustCompile(`(?i)\bkolors\b`),
	regexp.MustCompile(`(?i)seedream`),
	regexp.MustCompile(`(?i)cogview`),
	regexp.MustCompile(`(?i)(^|[-_/])image([-_]|$)`),
	regexp.MustCompile(`(?i)image-(edit|generation|preview)`),

	// 生视频
	regexp.MustCompile(`(?i)\bsora\b`),
	regexp.MustCompile(`(?i)\bveo-?\d`),
	regexp.MustCompile(`(?i)\bkling\b`),
	regexp.MustCompile(`(?i)runway`),
	regexp.MustCompile(`(?i)\bpika\b`),
	regexp.MustCompile(`(?i)seedance`),
	regexp.MustCompile(`(?i)hailuo`),

	// 语音 / 音乐
	regexp.MustCompile(`(?i)whisper`),
	regexp.MustCompile(`(?i)\btts\b`),
	regexp.MustCompile(`(?i)text-to-speech`),
	regexp.MustCompile(`(?i)speech`),
	regexp.MustCompile(`(?i)\baudio\b`),
	regexp.MustCompile(`(?i)lyria`),
	regexp.MustCompile(`(?i)\bmusic\b`),
	regexp.MustCompile(`(?i)\bvoice\b`),
	regexp.MustCompile(`(?i)realtime`),

	// 向量 / 重排 / 审核
	regexp.MustCompile(`(?i)embed`),
	regexp.MustCompile(`(?i)\bbge-`),
	regexp.MustCompile(`(?i)\bgte-`),
	regexp.MustCompile(`(?i)rerank`),
	regexp.MustCompile(`(?i)moderation`),
}

// IsChatModel 判断这个模型能不能用来聊天补全。
func IsChatModel(id string) bool {
	for _, pattern := range excluded {
		if pattern.MatchString(id) {
			return false
		}
	}
	return true
}

// FilterChatModels 过滤掉非对话模型，保持原有顺序。
func FilterChatModels(ids []string) []string {
	out := make([]string, 0, len(ids))
	for _, id := range ids {
		if IsChatModel(id) {
			out = append(out, id)
		}
	}
	return out
}

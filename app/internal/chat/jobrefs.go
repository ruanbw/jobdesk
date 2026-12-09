package chat

import (
	"crypto/sha1"
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"jobdesk/internal/store"
)

// JobRef 是输入框里 @ 引用的岗位；Title/Company 只是前端展示用，
// 真正的 JD 以岗位 ID 从本地库里取，避免前端拼一份可能过期的文案。
type JobRef struct {
	ID      string `json:"id"`
	Title   string `json:"title"`
	Company string `json:"company"`
}

const (
	// 一次消息里最多引用多少个岗位（再多模型也读不过来）
	maxJobRefs = 8
	// 引用岗位的 JD 写在会话目录的这个子目录，Agent 用 read 读取
	referencedSubdir = "referenced"
)

// prepareJobRefs 把被 @ 引用的岗位 JD 写成 context/referenced/<id>.md，
// 返回给前端消息追加的说明行。找不到的岗位只留标题，不阻断发送。
func (s *Service) prepareJobRefs(sessionID string, refs []JobRef) ([]string, error) {
	if len(refs) == 0 {
		return nil, nil
	}
	dir := filepath.Join(s.ConversationDir(sessionID), "context", referencedSubdir)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return nil, err
	}

	st := s.getStore()
	seen := make(map[string]bool, len(refs))
	notes := make([]string, 0, len(refs))

	for _, ref := range refs {
		id := strings.TrimSpace(ref.ID)
		if id == "" || seen[id] {
			continue
		}
		seen[id] = true
		if len(notes) >= maxJobRefs {
			break
		}

		title := firstNonEmpty(ref.Title, id)
		var job *store.Job
		if st != nil {
			found, err := st.GetJob(id)
			if err != nil {
				return nil, err
			}
			job = found
		}
		if job == nil {
			notes = append(notes, fmt.Sprintf("- %s（ID %s）：本地岗位库中找不到，职位描述不可用。", title, id))
			continue
		}

		// 文件名附 ID 摘要：仅清洗后的名字可能碰撞（a/b 与 a_b、超长 ID 前缀相同），
		// 碰撞会让后写者覆盖先写者的 JD、备注却指向同一文件。
		sum := sha1.Sum([]byte(job.ID))
		name := fmt.Sprintf("%s-%x.md", safeJobFilename(job.ID), sum[:4])
		path := filepath.Join(dir, name)
		if err := os.WriteFile(path, []byte(formatJobMarkdown(*job, false)), 0o600); err != nil {
			return nil, fmt.Errorf("写入引用岗位 %q 失败: %w", title, err)
		}
		notes = append(notes, fmt.Sprintf("- %s（%s）：职位描述见 context/%s/%s",
			firstNonEmpty(job.Title, title), firstNonEmpty(job.Company, "未知公司"), referencedSubdir, name))
	}
	return notes, nil
}

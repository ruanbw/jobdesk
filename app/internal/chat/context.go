package chat

import (
	"crypto/sha256"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"

	"jobdesk/internal/atomicfile"

	"jobdesk/internal/store"
)

const (
	maxContextJobsIndex = 200
	maxContextJobFiles  = 50
	focusedJobMetaFile  = ".focused-job"
)

type ContextSummary struct {
	HasResume      bool   `json:"hasResume"`
	ResumeName     string `json:"resumeName"`
	ResumeSyncedAt int64  `json:"resumeSyncedAt"`
	JobCount       int    `json:"jobCount"`
}

func (s *Service) SetStore(st *store.Store) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.store = st
}

func (s *Service) getStore() *store.Store {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.store
}

func (s *Service) setFocusedJob(sessionID, jobID string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.focusedJobs == nil {
		s.focusedJobs = map[string]string{}
	}
	if jobID == "" {
		delete(s.focusedJobs, sessionID)
		return
	}
	s.focusedJobs[sessionID] = jobID
}

func (s *Service) focusedJob(sessionID string) string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.focusedJobs[sessionID]
}

func (s *Service) ContextSummary() (ContextSummary, error) {
	st := s.getStore()
	if st == nil {
		return ContextSummary{}, nil
	}

	resume, err := st.LatestResume()
	if err != nil {
		return ContextSummary{}, err
	}
	jobs, err := st.ListJobs(maxContextJobsIndex)
	if err != nil {
		return ContextSummary{}, err
	}

	summary := ContextSummary{
		JobCount: len(jobs),
	}
	if resume != nil {
		summary.HasResume = true
		summary.ResumeName = strings.TrimSpace(resume.Name)
		summary.ResumeSyncedAt = resume.SyncedAt
	}
	return summary, nil
}

func (s *Service) SyncContext(conversationDir string, focusedJobID string) error {
	conversationDir = strings.TrimSpace(conversationDir)
	if conversationDir == "" {
		return errors.New("会话目录不能为空")
	}

	st := s.getStore()
	if st == nil {
		return nil
	}

	if err := os.MkdirAll(conversationDir, 0o700); err != nil {
		return err
	}

	focusedJobID = strings.TrimSpace(focusedJobID)
	metaPath := filepath.Join(conversationDir, focusedJobMetaFile)
	if focusedJobID != "" {
		if err := atomicfile.WriteFile(metaPath, []byte(focusedJobID+"\n"), 0o600); err != nil {
			return err
		}
	} else if raw, err := os.ReadFile(metaPath); err == nil {
		focusedJobID = strings.TrimSpace(string(raw))
	}

	contextDir := filepath.Join(conversationDir, "context")
	jobsDir := filepath.Join(contextDir, "jobs")
	if err := os.MkdirAll(jobsDir, 0o700); err != nil {
		return err
	}

	resume, err := st.LatestResume()
	if err != nil {
		return err
	}
	jobs, err := st.ListJobs(maxContextJobsIndex)
	if err != nil {
		return err
	}

	if err := atomicfile.WriteFile(filepath.Join(contextDir, "resume.md"), []byte(formatResumeMarkdown(resume)), 0o600); err != nil {
		return err
	}

	usedNames := make(map[string]int, minInt(len(jobs), maxContextJobFiles))
	detailPaths := make(map[string]string, minInt(len(jobs), maxContextJobFiles))
	keepFiles := make(map[string]bool, minInt(len(jobs), maxContextJobFiles))

	exportCount := minInt(len(jobs), maxContextJobFiles)
	for i := 0; i < exportCount; i++ {
		job := jobs[i]
		filename := uniqueSafeJobFilename(job.ID, usedNames) + ".md"
		relPath := "context/jobs/" + filename
		detailPaths[job.ID] = relPath
		keepFiles[filename] = true

		content := formatJobMarkdown(job, false)
		if err := atomicfile.WriteFile(filepath.Join(jobsDir, filename), []byte(content), 0o600); err != nil {
			return err
		}
	}

	if entries, err := os.ReadDir(jobsDir); err == nil {
		for _, entry := range entries {
			if entry.IsDir() || !strings.HasSuffix(entry.Name(), ".md") {
				continue
			}
			if !keepFiles[entry.Name()] {
				_ = os.Remove(filepath.Join(jobsDir, entry.Name()))
			}
		}
	}

	// @ 引用岗位的 JD（context/referenced/）按条消息写入、发送前刚被 prepareJobRefs 重写；
	// SyncContext 在发送前先行执行，清掉上一条消息的引用与已删岗位的过期 JD，
	// 避免模型在后续轮次 workspace_ls/grep 扫到旧引用当成当前数据。此处不重建该目录。
	refDir := filepath.Join(contextDir, referencedSubdir)
	if entries, err := os.ReadDir(refDir); err == nil {
		for _, entry := range entries {
			if !entry.IsDir() && strings.HasSuffix(entry.Name(), ".md") {
				_ = os.Remove(filepath.Join(refDir, entry.Name()))
			}
		}
	}

	jobsIndex := formatJobsIndexMarkdown(jobs, detailPaths, exportCount)
	if err := atomicfile.WriteFile(filepath.Join(contextDir, "jobs.md"), []byte(jobsIndex), 0o600); err != nil {
		return err
	}

	if focusedJobID != "" {
		var focused *store.Job
		for i := range jobs {
			if jobs[i].ID == focusedJobID {
				focused = &jobs[i]
				break
			}
		}
		var currentContent string
		if focused != nil {
			currentContent = formatJobMarkdown(*focused, true)
		} else {
			currentContent = fmt.Sprintf("# 当前聚焦岗位\n\n未在本地岗位库中找到 ID 为 `%s` 的岗位记录（可能已被清理或尚未同步）。\n", escapeInlineCode(focusedJobID))
		}
		if err := atomicfile.WriteFile(filepath.Join(contextDir, "current-job.md"), []byte(currentContent), 0o600); err != nil {
			return err
		}
	}

	// 设计工作区快照：让模型每次发消息前都能看到当前模板样式与可用工具。
	if bridge := s.getAgentTools(); bridge != nil {
		if err := bridge.WriteDesignContext(conversationDir); err != nil {
			return err
		}
	}

	return nil
}

func (s *Service) findJob(jobID string) *store.Job {
	st := s.getStore()
	if st == nil || strings.TrimSpace(jobID) == "" {
		return nil
	}
	jobs, err := st.ListJobs(maxContextJobsIndex)
	if err != nil {
		return nil
	}
	for i := range jobs {
		if jobs[i].ID == jobID {
			return &jobs[i]
		}
	}
	return nil
}

func safeJobFilename(id string) string {
	raw := strings.TrimSpace(id)
	var b strings.Builder
	b.Grow(len(raw))
	prevUnderscore := false
	for _, r := range raw {
		ok := (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9') || r == '-' || r == '_'
		if ok {
			b.WriteRune(r)
			prevUnderscore = false
			continue
		}
		if !prevUnderscore {
			b.WriteByte('_')
			prevUnderscore = true
		}
	}
	cleaned := strings.Trim(b.String(), "_-")
	if len(cleaned) > 80 {
		cleaned = strings.TrimRight(cleaned[:80], "_-")
	}
	if cleaned == "" {
		if raw == "" {
			return "job"
		}
		sum := sha256.Sum256([]byte(raw))
		return fmt.Sprintf("job-%x", sum[:6])
	}
	return cleaned
}

func uniqueSafeJobFilename(id string, used map[string]int) string {
	base := safeJobFilename(id)
	count := used[base]
	used[base] = count + 1
	if count == 0 {
		return base
	}
	return fmt.Sprintf("%s-%d", base, count+1)
}

func formatResumeMarkdown(resume *store.Resume) string {
	var b strings.Builder
	b.WriteString("# 我的在线简历\n\n")
	if resume == nil {
		b.WriteString("暂未同步在线简历。\n\n")
		b.WriteString("提示：请在浏览器打开 BOSS 直聘「在线简历」页面，并在侧边栏点击「同步简历」，同步后此处会自动更新。\n")
		return b.String()
	}

	if name := strings.TrimSpace(resume.Name); name != "" {
		b.WriteString("- 姓名：" + name + "\n")
	}
	if phone := strings.TrimSpace(resume.Phone); phone != "" {
		b.WriteString("- 电话：" + phone + "\n")
	}
	if email := strings.TrimSpace(resume.Email); email != "" {
		b.WriteString("- 邮箱：" + email + "\n")
	}
	if resume.SyncedAt > 0 {
		b.WriteString("- 同步时间：" + formatTimestamp(resume.SyncedAt) + "\n")
	}
	if url := strings.TrimSpace(resume.URL); url != "" {
		b.WriteString("- 来源链接：" + url + "\n")
	}

	wroteSection := false
	for _, section := range resume.Sections {
		text := strings.TrimSpace(section.Text)
		if text == "" {
			continue
		}
		label := strings.TrimSpace(section.Label)
		if label == "" {
			label = strings.TrimSpace(section.Key)
		}
		if label == "" {
			label = "未命名分区"
		}
		b.WriteString("\n## " + label + "\n\n")
		b.WriteString(text + "\n")
		wroteSection = true
	}

	if !wroteSection {
		if text := strings.TrimSpace(resume.Text); text != "" {
			b.WriteString("\n## 简历全文\n\n")
			b.WriteString(text + "\n")
		} else {
			b.WriteString("\n（简历正文为空）\n")
		}
	}

	return b.String()
}

func formatJobsIndexMarkdown(jobs []store.Job, detailPaths map[string]string, exportedCount int) string {
	var b strings.Builder
	b.WriteString("# 最近浏览的岗位目录\n\n")
	if len(jobs) == 0 {
		b.WriteString("暂无已同步的岗位记录。\n\n")
		b.WriteString("提示：在浏览器打开 BOSS 直聘岗位详情页时，扩展会自动将职位信息同步到本地。\n")
		return b.String()
	}

	b.WriteString(fmt.Sprintf("共 %d 个已同步岗位（最近 %d 个已导出完整 JD 到 `context/jobs/` 目录，按最近查看时间倒序排列）。\n\n", len(jobs), exportedCount))
	b.WriteString("| 岗位 ID | 职位 | 公司 | 薪资 | 匹配度 | 阶段 | 条件 | 浏览次数 | 最近查看时间 | 详细文件 |\n")
	b.WriteString("| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |\n")

	for _, job := range jobs {
		title := fallbackText(job.Title, "未命名岗位")
		company := fallbackText(job.Company, "—")
		salary := fallbackText(job.Salary, "—")
		matchLabel := formatMatchLevel(job.MatchLevel)
		stageLabel := formatStage(job.Stage)
		meta := fallbackText(strings.Join(job.Meta, " / "), "—")
		lastSeen := fallbackText(formatTimestamp(job.LastSeen), "—")
		fileCell := "—"
		if path, ok := detailPaths[job.ID]; ok {
			fileCell = "`" + path + "`"
		}
		b.WriteString(fmt.Sprintf("| `%s` | %s | %s | %s | %s | %s | %s | %d | %s | %s |\n",
			escapeTableCell(escapeInlineCode(job.ID)),
			escapeTableCell(title),
			escapeTableCell(company),
			escapeTableCell(salary),
			escapeTableCell(matchLabel),
			escapeTableCell(stageLabel),
			escapeTableCell(meta),
			job.Visits,
			escapeTableCell(lastSeen),
			fileCell,
		))
	}

	return b.String()
}

func formatStage(stage string) string {
	if strings.TrimSpace(stage) == "" {
		return "仅浏览"
	}
	return store.StageLabel(stage)
}

func formatMatchLevel(level string) string {
	switch strings.TrimSpace(level) {
	case "high":
		return "高匹配"
	case "medium":
		return "方向相关"
	case "low":
		return "跨栈"
	default:
		return "—"
	}
}

func formatJobMarkdown(job store.Job, focused bool) string {
	var b strings.Builder
	title := fallbackText(job.Title, "未命名岗位")
	if focused {
		b.WriteString("# 当前聚焦岗位：" + title + "\n\n")
	} else {
		b.WriteString("# " + title + "\n\n")
	}

	b.WriteString("- 岗位 ID：`" + escapeInlineCode(job.ID) + "`\n")
	if company := strings.TrimSpace(job.Company); company != "" {
		b.WriteString("- 公司：" + company + "\n")
	}
	if salary := strings.TrimSpace(job.Salary); salary != "" {
		b.WriteString("- 薪资：" + salary + "\n")
	}
	if len(job.Meta) > 0 {
		b.WriteString("- 条件：" + strings.Join(job.Meta, " / ") + "\n")
	}
	if len(job.Tags) > 0 {
		b.WriteString("- 标签：" + strings.Join(job.Tags, "、") + "\n")
	}
	b.WriteString(fmt.Sprintf("- 浏览次数：%d\n", job.Visits))
	if job.FirstSeen > 0 {
		b.WriteString("- 首次查看：" + formatTimestamp(job.FirstSeen) + "\n")
	}
	if job.LastSeen > 0 {
		b.WriteString("- 最近查看：" + formatTimestamp(job.LastSeen) + "\n")
	}
	if url := strings.TrimSpace(job.URL); url != "" {
		b.WriteString("- 原页面链接：" + url + "\n")
	}
	if match := strings.TrimSpace(job.MatchLevel); match != "" {
		b.WriteString(fmt.Sprintf("- 匹配度评估：%s（%s）\n", formatMatchLevel(match), match))
	}
	if len(job.MatchGaps) > 0 {
		b.WriteString("- 简历缺口：" + strings.Join(job.MatchGaps, "、") + "\n")
	}
	if len(job.MatchTransferable) > 0 {
		b.WriteString("- 可迁移能力：" + strings.Join(job.MatchTransferable, "、") + "\n")
	}
	b.WriteString("- 求职阶段：" + formatStage(job.Stage) + "\n")
	if job.Pinned {
		b.WriteString("- 已手动保留（不会因时间久远被自动清理）\n")
	}
	if job.StageUpdatedAt > 0 {
		b.WriteString("- 阶段更新时间：" + formatTimestamp(job.StageUpdatedAt) + "\n")
	}
	if note := strings.TrimSpace(job.Note); note != "" {
		b.WriteString("\n## 我的备注\n\n")
		b.WriteString(clampRunes(note, 300) + "\n")
	}

	if greeting := strings.TrimSpace(job.LastGreeting); greeting != "" {
		b.WriteString("\n## 最近生成的打招呼语\n\n")
		b.WriteString(greeting + "\n")
		if job.GreetingUpdatedAt > 0 {
			b.WriteString("\n- 生成时间：" + formatTimestamp(job.GreetingUpdatedAt) + "\n")
		}
	}

	b.WriteString("\n## 职位描述\n\n")
	if desc := strings.TrimSpace(job.Description); desc != "" {
		b.WriteString(desc + "\n")
	} else {
		b.WriteString("（暂无职位描述）\n")
	}

	return b.String()
}

func formatTimestamp(ms int64) string {
	if ms <= 0 {
		return ""
	}
	return time.UnixMilli(ms).Local().Format("2006-01-02 15:04:05")
}

func escapeTableCell(s string) string {
	s = strings.ReplaceAll(s, "\r\n", " ")
	s = strings.ReplaceAll(s, "\n", " ")
	s = strings.ReplaceAll(s, "|", "\\|")
	return strings.TrimSpace(s)
}

func escapeInlineCode(s string) string {
	return strings.ReplaceAll(strings.TrimSpace(s), "`", "'")
}

func fallbackText(s, fallback string) string {
	if strings.TrimSpace(s) == "" {
		return fallback
	}
	return strings.TrimSpace(s)
}

func minInt(a, b int) int {
	if a < b {
		return a
	}
	return b
}

func clampRunes(text string, limit int) string {
	runes := []rune(text)
	if len(runes) <= limit {
		return text
	}
	return string(runes[:limit]) + "…"
}

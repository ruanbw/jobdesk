package store

import (
	"errors"
	"strings"
	"time"

	"gorm.io/gorm"
)

// 求职进度阶段。空字符串表示「仅浏览」，尚未进入投递流程。
const (
	StageNone      = ""
	StageSaved     = "saved"        // 收藏 / 待投
	StageGreeted   = "greeted"      // 已打招呼
	StageApplied   = "applied"      // 已投简历
	StageInterview = "interviewing" // 面试中
	StageOffer     = "offer"        // 已拿 Offer
	StageRejected  = "rejected"     // 已挂
	StageIgnored   = "ignored"      // 不合适
)

// maxNoteRunes 限制单条备注长度，避免长文本把列表查询拖慢。
const maxNoteRunes = 4000

// ValidStage 判断阶段值是否合法（空字符串也算合法，表示仅浏览）。
func ValidStage(stage string) bool {
	switch stage {
	case StageNone, StageSaved, StageGreeted, StageApplied, StageInterview, StageOffer, StageRejected, StageIgnored:
		return true
	default:
		return false
	}
}

// StageLabel 返回阶段的中文展示名。
func StageLabel(stage string) string {
	switch stage {
	case StageSaved:
		return "待投递"
	case StageGreeted:
		return "已打招呼"
	case StageApplied:
		return "已投简历"
	case StageInterview:
		return "面试中"
	case StageOffer:
		return "已拿 Offer"
	case StageRejected:
		return "已挂"
	case StageIgnored:
		return "不合适"
	default:
		return "仅浏览"
	}
}

// IsProtected 判断岗位是否应免于自动清理：进入投递流程（非仅浏览/不合适）或被手动保留。
func IsProtected(job Job) bool {
	return job.Pinned || (job.Stage != StageNone && job.Stage != StageIgnored)
}

// JobEvent 是岗位进度时间线上的一条记录。
type JobEvent struct {
	ID        int64  `json:"id"`
	JobID     string `json:"jobId"`
	Kind      string `json:"kind"` // manual | auto | note | pin
	FromStage string `json:"fromStage"`
	ToStage   string `json:"toStage"`
	Note      string `json:"note"`
	At        int64  `json:"at"`
}

func (JobEvent) TableName() string { return "job_events" }

// Funnel 是投递漏斗统计，所有计数都是「进入该阶段及以后」的岗位数。
type Funnel struct {
	Total         int     `json:"total"`         // 岗位库总数
	Viewed        int     `json:"viewed"`        // 仅浏览
	Greeted       int     `json:"greeted"`       // 已打招呼及以后
	Applied       int     `json:"applied"`       // 已投简历及以后
	Interviewing  int     `json:"interviewing"`  // 面试中及以后
	Offer         int     `json:"offer"`         // Offer
	GreetRate     float64 `json:"greetRate"`     // 打招呼 / 总数
	ApplyRate     float64 `json:"applyRate"`     // 投递 / 打招呼
	InterviewRate float64 `json:"interviewRate"` // 面试 / 投递
	OfferRate     float64 `json:"offerRate"`     // Offer / 面试
}

// UpdateJobStage 更新岗位进度阶段并写一条时间线事件；阶段未变化时不重复写事件。
func (s *Store) UpdateJobStage(jobID, stage string, at int64) error {
	jobID = strings.TrimSpace(jobID)
	if jobID == "" {
		return errors.New("jobID 不能为空")
	}
	stage = strings.TrimSpace(stage)
	if !ValidStage(stage) {
		return errors.New("无效的求职阶段")
	}
	if at == 0 {
		at = nowMillis()
	}

	return s.db.Transaction(func(tx *gorm.DB) error {
		var job Job
		err := tx.Where("id = ?", jobID).First(&job).Error
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return errors.New("岗位不存在")
		}
		if err != nil {
			return err
		}
		if job.Stage == stage {
			return nil
		}
		if err := tx.Model(&Job{}).Where("id = ?", jobID).
			Updates(map[string]any{"stage": stage, "stage_updated_at": at}).Error; err != nil {
			return err
		}
		return tx.Create(&JobEvent{
			JobID:     jobID,
			Kind:      "manual",
			FromStage: job.Stage,
			ToStage:   stage,
			At:        at,
		}).Error
	})
}

// UpdateJobNote 保存岗位备注（超过 4000 字截断）。
func (s *Store) UpdateJobNote(jobID, note string) error {
	jobID = strings.TrimSpace(jobID)
	if jobID == "" {
		return errors.New("jobID 不能为空")
	}
	note = strings.TrimSpace(note)
	if runes := []rune(note); len(runes) > maxNoteRunes {
		note = string(runes[:maxNoteRunes])
	}
	res := s.db.Model(&Job{}).Where("id = ?", jobID).Update("note", note)
	if res.Error != nil {
		return res.Error
	}
	if res.RowsAffected == 0 {
		return errors.New("岗位不存在")
	}
	return nil
}

// SetJobPinned 手动保留 / 取消保留岗位；保留的岗位不会被自动清理。
func (s *Store) SetJobPinned(jobID string, pinned bool) error {
	jobID = strings.TrimSpace(jobID)
	if jobID == "" {
		return errors.New("jobID 不能为空")
	}
	res := s.db.Model(&Job{}).Where("id = ?", jobID).Update("pinned", pinned)
	if res.Error != nil {
		return res.Error
	}
	if res.RowsAffected == 0 {
		return errors.New("岗位不存在")
	}
	return nil
}

// ListJobEvents 按时间倒序返回岗位的进度时间线（最多 50 条）。
func (s *Store) ListJobEvents(jobID string) ([]JobEvent, error) {
	jobID = strings.TrimSpace(jobID)
	if jobID == "" {
		return []JobEvent{}, nil
	}
	events := make([]JobEvent, 0, 16)
	if err := s.db.Where("job_id = ?", jobID).Order("at DESC, id DESC").Limit(50).Find(&events).Error; err != nil {
		return nil, err
	}
	return events, nil
}

// StageStats 统计各阶段的岗位数量（包含仅浏览）。
func (s *Store) StageStats() (map[string]int, error) {
	var rows []struct {
		Stage string `gorm:"column:stage"`
		Count int    `gorm:"column:count"`
	}
	if err := s.db.Model(&Job{}).Select("stage, COUNT(*) AS count").Group("stage").Scan(&rows).Error; err != nil {
		return nil, err
	}
	stats := map[string]int{}
	for _, row := range rows {
		stats[row.Stage] = row.Count
	}
	return stats, nil
}

// Funnel 统计投递漏斗：各阶段是「进入该阶段及以后」的累计数。
func (s *Store) Funnel() (Funnel, error) {
	stats, err := s.StageStats()
	if err != nil {
		return Funnel{}, err
	}

	f := Funnel{}
	for _, count := range stats {
		f.Total += count
	}
	f.Viewed = f.Total
	f.Greeted = stats[StageGreeted] + stats[StageApplied] + stats[StageInterview] + stats[StageOffer] + stats[StageRejected]
	f.Applied = stats[StageApplied] + stats[StageInterview] + stats[StageOffer] + stats[StageRejected]
	f.Interviewing = stats[StageInterview] + stats[StageOffer]
	f.Offer = stats[StageOffer]

	f.GreetRate = ratio(f.Greeted, f.Total)
	f.ApplyRate = ratio(f.Applied, f.Greeted)
	f.InterviewRate = ratio(f.Interviewing, f.Applied)
	f.OfferRate = ratio(f.Offer, f.Interviewing)
	return f, nil
}

func ratio(part, total int) float64 {
	if total <= 0 {
		return 0
	}
	return float64(part) / float64(total)
}

// advanceStageAfterGreeting 在生成打招呼语后把「仅浏览 / 待投递」自动推进到「已打招呼」。
func (s *Store) advanceStageAfterGreeting(jobID string, at int64) error {
	if jobID == "" {
		return nil
	}
	return s.db.Transaction(func(tx *gorm.DB) error {
		var job Job
		err := tx.Where("id = ?", jobID).First(&job).Error
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil
		}
		if err != nil {
			return err
		}
		if job.Stage != StageNone && job.Stage != StageSaved {
			return nil
		}
		if err := tx.Model(&Job{}).Where("id = ?", jobID).
			Updates(map[string]any{"stage": StageGreeted, "stage_updated_at": at}).Error; err != nil {
			return err
		}
		return tx.Create(&JobEvent{
			JobID:     jobID,
			Kind:      "auto",
			FromStage: job.Stage,
			ToStage:   StageGreeted,
			Note:      "生成打招呼语后自动推进",
			At:        at,
		}).Error
	})
}

// pruneJobs 删除过期或超额的岗位，但保护进入投递流程或手动保留的岗位。
func (s *Store) pruneJobs(tx *gorm.DB, cutoff int64) error {
	protected := "pinned = 1 OR (stage <> '' AND stage <> '" + StageIgnored + "')"

	if err := tx.Where("last_seen < ? AND NOT ("+protected+")", cutoff).Delete(&Job{}).Error; err != nil {
		return err
	}

	keepJobs := tx.Model(&Job{}).
		Select("id").
		Where("NOT (" + protected + ")").
		Order("last_seen DESC").
		Limit(maxJobs)
	if err := tx.Where("NOT ("+protected+") AND id NOT IN (?)", keepJobs).Delete(&Job{}).Error; err != nil {
		return err
	}

	allJobs := tx.Model(&Job{}).Select("id")
	if err := tx.Where("job_id NOT IN (?)", allJobs).Delete(&visitRecord{}).Error; err != nil {
		return err
	}
	return tx.Where("job_id NOT IN (?)", allJobs).Delete(&JobEvent{}).Error
}

// 供 Prune 使用的时间截断（毫秒）。
func cutoffMillis(now time.Time) int64 {
	return now.AddDate(0, 0, -retentionDays).UnixMilli()
}

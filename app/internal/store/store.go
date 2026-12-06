package store

import (
	"errors"
	"time"

	"github.com/glebarez/sqlite"
	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
	"gorm.io/gorm/logger"
)

// 时间统一用毫秒，和扩展侧的 Date.now() 对齐。
const (
	retentionDays = 30
	maxJobs       = 200
	maxResumes    = 20
)

type Job struct {
	ID          string   `json:"id" gorm:"primaryKey;column:id"`
	Title       string   `json:"title" gorm:"column:title;not null;default:''"`
	Salary      string   `json:"salary" gorm:"column:salary;not null;default:''"`
	Company     string   `json:"company" gorm:"column:company;not null;default:''"`
	Meta        []string `json:"meta" gorm:"column:meta;serializer:json;not null;default:'[]'"`
	Tags        []string `json:"tags" gorm:"column:tags;serializer:json;not null;default:'[]'"`
	Description string   `json:"description" gorm:"column:description;not null;default:''"`
	URL         string   `json:"url" gorm:"column:url;not null;default:''"`
	Visits      int      `json:"visits" gorm:"column:visits;not null;default:0"`
	FirstSeen   int64    `json:"firstSeen" gorm:"column:first_seen;not null"`
	LastSeen    int64    `json:"lastSeen" gorm:"column:last_seen;not null;index:idx_jobs_last_seen,sort:desc"`
}

type Section struct {
	Key   string `json:"key"`
	Label string `json:"label"`
	Text  string `json:"text"`
}

type Resume struct {
	Name     string    `json:"name"`
	Phone    string    `json:"phone"`
	Email    string    `json:"email"`
	Sections []Section `json:"sections"`
	Text     string    `json:"text"`
	URL      string    `json:"url"`
	SyncedAt int64     `json:"syncedAt"`
}

// Provider 是用户配置的一个模型平台（密钥按用户选择明文存库）
type Provider struct {
	ID           string   `json:"id" gorm:"primaryKey;column:id"`
	PresetID     string   `json:"presetId" gorm:"column:preset_id;not null;default:''"`
	Name         string   `json:"name" gorm:"column:name;not null;default:''"`
	Kind         string   `json:"kind" gorm:"column:kind;not null;default:'openai'"`
	BaseURL      string   `json:"baseUrl" gorm:"column:base_url;not null;default:''"`
	APIKey       string   `json:"apiKey" gorm:"column:api_key;not null;default:''"`
	Models       []string `json:"models" gorm:"column:models;serializer:json;not null;default:'[]'"`
	DefaultModel string   `json:"defaultModel" gorm:"column:default_model;not null;default:''"`
	UpdatedAt    int64    `json:"updatedAt" gorm:"column:updated_at;not null"`
}

type visitRecord struct {
	ID        int64  `gorm:"primaryKey;autoIncrement;column:id"`
	JobID     string `gorm:"column:job_id;not null;index:idx_visits_job"`
	VisitedAt int64  `gorm:"column:visited_at;not null"`
}

func (visitRecord) TableName() string { return "visits" }

type settingRecord struct {
	Key   string `gorm:"primaryKey;column:key"`
	Value string `gorm:"column:value;not null;default:''"`
}

func (settingRecord) TableName() string { return "settings" }

type resumeRecord struct {
	ID       int64     `gorm:"primaryKey;autoIncrement;column:id"`
	Name     string    `gorm:"column:name;not null;default:''"`
	Phone    string    `gorm:"column:phone;not null;default:''"`
	Email    string    `gorm:"column:email;not null;default:''"`
	Sections []Section `gorm:"column:sections;serializer:json;not null;default:'[]'"`
	Text     string    `gorm:"column:text;not null;default:''"`
	URL      string    `gorm:"column:url;not null;default:''"`
	SyncedAt int64     `gorm:"column:synced_at;not null"`
}

func (resumeRecord) TableName() string { return "resumes" }

// schema 每张表写在一行里：AutoMigrate 的 SQLite 迁移器按逗号拆多行 DDL 会丢列，
// 老库（早期手写 DDL）一旦触发重建就把 NOT NULL 列写成 NULL（first_seen 报错）。
// 建表交给这里的 DDL，结构变更时在这里加列。
const schema = `
CREATE TABLE IF NOT EXISTS jobs (id TEXT PRIMARY KEY, title TEXT NOT NULL DEFAULT '', salary TEXT NOT NULL DEFAULT '', company TEXT NOT NULL DEFAULT '', meta TEXT NOT NULL DEFAULT '[]', tags TEXT NOT NULL DEFAULT '[]', description TEXT NOT NULL DEFAULT '', url TEXT NOT NULL DEFAULT '', visits INTEGER NOT NULL DEFAULT 0, first_seen INTEGER NOT NULL, last_seen INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS idx_jobs_last_seen ON jobs(last_seen DESC);
CREATE TABLE IF NOT EXISTS visits (id INTEGER PRIMARY KEY AUTOINCREMENT, job_id TEXT NOT NULL, visited_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS idx_visits_job ON visits(job_id);
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL DEFAULT '');
CREATE TABLE IF NOT EXISTS providers (id TEXT PRIMARY KEY, preset_id TEXT NOT NULL DEFAULT '', name TEXT NOT NULL DEFAULT '', kind TEXT NOT NULL DEFAULT 'openai', base_url TEXT NOT NULL DEFAULT '', api_key TEXT NOT NULL DEFAULT '', models TEXT NOT NULL DEFAULT '[]', default_model TEXT NOT NULL DEFAULT '', updated_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS resumes (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL DEFAULT '', phone TEXT NOT NULL DEFAULT '', email TEXT NOT NULL DEFAULT '', sections TEXT NOT NULL DEFAULT '[]', text TEXT NOT NULL DEFAULT '', url TEXT NOT NULL DEFAULT '', synced_at INTEGER NOT NULL);
`

type Store struct {
	db *gorm.DB
}

func Open(path string) (*Store, error) {
	dsn := path + "?_pragma=busy_timeout(5000)&_pragma=journal_mode(WAL)&_pragma=foreign_keys(1)"
	db, err := gorm.Open(sqlite.Open(dsn), &gorm.Config{
		Logger: logger.Default.LogMode(logger.Silent),
	})
	if err != nil {
		return nil, err
	}

	sqlDB, err := db.DB()
	if err != nil {
		return nil, err
	}
	// 单连接串行写入，彻底避免 SQLite WAL 在并发写入下的锁竞争
	sqlDB.SetMaxOpenConns(1)

	if err := db.Exec(schema).Error; err != nil {
		_ = sqlDB.Close()
		return nil, err
	}
	return &Store{db: db}, nil
}

func (s *Store) Close() error {
	sqlDB, err := s.db.DB()
	if err != nil {
		return err
	}
	return sqlDB.Close()
}

func (s *Store) UpsertJob(job Job) error {
	if job.ID == "" {
		return errors.New("job.id 不能为空")
	}
	now := nowMillis()
	if job.FirstSeen == 0 {
		job.FirstSeen = now
	}
	if job.LastSeen == 0 {
		job.LastSeen = now
	}
	job.Meta = orEmpty(job.Meta)
	job.Tags = orEmpty(job.Tags)
	job.Visits = 0

	// 抓空的字段不覆盖库里的旧值
	return s.db.Clauses(clause.OnConflict{
		Columns: []clause.Column{{Name: "id"}},
		DoUpdates: clause.Assignments(map[string]any{
			"title":       gorm.Expr("CASE WHEN excluded.title <> '' THEN excluded.title ELSE jobs.title END"),
			"salary":      gorm.Expr("CASE WHEN excluded.salary <> '' THEN excluded.salary ELSE jobs.salary END"),
			"company":     gorm.Expr("CASE WHEN excluded.company <> '' THEN excluded.company ELSE jobs.company END"),
			"meta":        gorm.Expr("CASE WHEN excluded.meta <> '[]' THEN excluded.meta ELSE jobs.meta END"),
			"tags":        gorm.Expr("CASE WHEN excluded.tags <> '[]' THEN excluded.tags ELSE jobs.tags END"),
			"description": gorm.Expr("CASE WHEN excluded.description <> '' THEN excluded.description ELSE jobs.description END"),
			"url":         gorm.Expr("CASE WHEN excluded.url <> '' THEN excluded.url ELSE jobs.url END"),
			"last_seen":   gorm.Expr("MAX(jobs.last_seen, excluded.last_seen)"),
		}),
	}).Create(&job).Error
}

func (s *Store) AddVisit(jobID string, at int64) error {
	if at == 0 {
		at = nowMillis()
	}
	return s.db.Transaction(func(tx *gorm.DB) error {
		if err := tx.Create(&visitRecord{JobID: jobID, VisitedAt: at}).Error; err != nil {
			return err
		}
		return tx.Model(&Job{}).Where("id = ?", jobID).Updates(map[string]any{
			"visits":    gorm.Expr("visits + 1"),
			"last_seen": gorm.Expr("MAX(last_seen, ?)", at),
		}).Error
	})
}

func (s *Store) ListJobs(limit int) ([]Job, error) {
	if limit <= 0 || limit > maxJobs {
		limit = maxJobs
	}
	jobs := make([]Job, 0, limit)
	if err := s.db.Order("last_seen DESC").Limit(limit).Find(&jobs).Error; err != nil {
		return nil, err
	}
	for i := range jobs {
		jobs[i].Meta = orEmpty(jobs[i].Meta)
		jobs[i].Tags = orEmpty(jobs[i].Tags)
	}
	return jobs, nil
}

// GetJob 按 ID 查询已保存的岗位信息，未找到时返回 (nil, nil)。
func (s *Store) GetJob(id string) (*Job, error) {
	if id == "" {
		return nil, nil
	}
	var job Job
	err := s.db.Where("id = ?", id).First(&job).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	job.Meta = orEmpty(job.Meta)
	job.Tags = orEmpty(job.Tags)
	return &job, nil
}

func (s *Store) SaveResume(resume Resume) error {
	if resume.SyncedAt == 0 {
		resume.SyncedAt = nowMillis()
	}
	rec := resumeRecord{
		Name:     resume.Name,
		Phone:    resume.Phone,
		Email:    resume.Email,
		Sections: orEmptySections(resume.Sections),
		Text:     resume.Text,
		URL:      resume.URL,
		SyncedAt: resume.SyncedAt,
	}
	return s.db.Create(&rec).Error
}

func (s *Store) LatestResume() (*Resume, error) {
	var rec resumeRecord
	err := s.db.Order("synced_at DESC").First(&rec).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &Resume{
		Name:     rec.Name,
		Phone:    rec.Phone,
		Email:    rec.Email,
		Sections: orEmptySections(rec.Sections),
		Text:     rec.Text,
		URL:      rec.URL,
		SyncedAt: rec.SyncedAt,
	}, nil
}

// Prune 保留最近 30 天、最多 200 条岗位以及最近 20 份简历快照
func (s *Store) Prune(now time.Time) error {
	cutoff := now.AddDate(0, 0, -retentionDays).UnixMilli()
	return s.db.Transaction(func(tx *gorm.DB) error {
		if err := tx.Where("visited_at < ?", cutoff).Delete(&visitRecord{}).Error; err != nil {
			return err
		}
		if err := tx.Where("last_seen < ?", cutoff).Delete(&Job{}).Error; err != nil {
			return err
		}
		keepJobs := tx.Model(&Job{}).Select("id").Order("last_seen DESC").Limit(maxJobs)
		if err := tx.Where("id NOT IN (?)", keepJobs).Delete(&Job{}).Error; err != nil {
			return err
		}
		allJobs := tx.Model(&Job{}).Select("id")
		if err := tx.Where("job_id NOT IN (?)", allJobs).Delete(&visitRecord{}).Error; err != nil {
			return err
		}
		keepResumes := tx.Model(&resumeRecord{}).Select("id").Order("synced_at DESC, id DESC").Limit(maxResumes)
		return tx.Where("id NOT IN (?)", keepResumes).Delete(&resumeRecord{}).Error
	})
}

func nowMillis() int64 { return time.Now().UnixMilli() }

func orEmpty(values []string) []string {
	if values == nil {
		return []string{}
	}
	return values
}

func orEmptySections(values []Section) []Section {
	if values == nil {
		return []Section{}
	}
	return values
}

func (s *Store) ListProviders() ([]Provider, error) {
	providers := make([]Provider, 0, 8)
	if err := s.db.Order("updated_at DESC").Find(&providers).Error; err != nil {
		return nil, err
	}
	for i := range providers {
		providers[i].Models = orEmpty(providers[i].Models)
	}
	return providers, nil
}

// UpsertProvider 保存平台配置；id 为空时新建
func (s *Store) UpsertProvider(p Provider) (Provider, error) {
	if p.BaseURL == "" {
		return p, errors.New("baseUrl 不能为空")
	}
	if p.ID == "" {
		p.ID = uuid.NewString()
	}
	if p.Kind == "" {
		p.Kind = "openai"
	}
	p.Models = orEmpty(p.Models)
	p.UpdatedAt = nowMillis()

	err := s.db.Clauses(clause.OnConflict{
		Columns:   []clause.Column{{Name: "id"}},
		UpdateAll: true,
	}).Create(&p).Error
	return p, err
}

func (s *Store) DeleteProvider(id string) error {
	return s.db.Where("id = ?", id).Delete(&Provider{}).Error
}

// SaveProviderModels 缓存拉到的模型列表
func (s *Store) SaveProviderModels(id string, models []string) error {
	return s.db.Model(&Provider{}).Where("id = ?", id).
		Select("models", "updated_at").
		Updates(Provider{Models: orEmpty(models), UpdatedAt: nowMillis()}).Error
}

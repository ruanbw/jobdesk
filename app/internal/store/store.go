package store

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"strings"
	"time"

	"github.com/glebarez/sqlite"
	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
	"gorm.io/gorm/logger"
	"os"
	"path/filepath"
	"regexp"
	"sort"
)

// ErrJobNotFound 岗位不存在（哨兵错误，API 层据此返回 404 而不是把内部错误原文透传）
var ErrJobNotFound = errors.New("岗位不存在")

// ErrInvalidResume 简历内容校验失败（API 层据此返回 400）
var ErrInvalidResume = errors.New("简历内容无效")

// 时间统一用毫秒，和扩展侧的 Date.now() 对齐。
const (
	retentionDays = 30
	maxJobs       = 200
	maxResumes    = 20
)

type Job struct {
	ID string `json:"id" gorm:"primaryKey;column:id"`
	// Source 是岗位来源：boss / liepin / zhilian，界面据此显示来源标记。
	Source            string   `json:"source" gorm:"column:source;not null;default:'boss'"`
	Title             string   `json:"title" gorm:"column:title;not null;default:''"`
	Salary            string   `json:"salary" gorm:"column:salary;not null;default:''"`
	Company           string   `json:"company" gorm:"column:company;not null;default:''"`
	Meta              []string `json:"meta" gorm:"column:meta;serializer:json;not null;default:'[]'"`
	Tags              []string `json:"tags" gorm:"column:tags;serializer:json;not null;default:'[]'"`
	Description       string   `json:"description" gorm:"column:description;not null;default:''"`
	URL               string   `json:"url" gorm:"column:url;not null;default:''"`
	Visits            int      `json:"visits" gorm:"column:visits;not null;default:0"`
	FirstSeen         int64    `json:"firstSeen" gorm:"column:first_seen;not null"`
	LastSeen          int64    `json:"lastSeen" gorm:"column:last_seen;not null;index:idx_jobs_last_seen,sort:desc"`
	MatchLevel        string   `json:"matchLevel" gorm:"column:match_level;not null;default:''"`
	MatchGaps         []string `json:"matchGaps" gorm:"column:match_gaps;serializer:json;not null;default:'[]'"`
	MatchTransferable []string `json:"matchTransferable" gorm:"column:match_transferable;serializer:json;not null;default:'[]'"`
	LastGreeting      string   `json:"lastGreeting" gorm:"column:last_greeting;not null;default:''"`
	GreetingUpdatedAt int64    `json:"greetingUpdatedAt" gorm:"column:greeting_updated_at;not null;default:0"`
	Stage             string   `json:"stage" gorm:"column:stage;not null;default:''"`
	Note              string   `json:"note" gorm:"column:note;not null;default:''"`
	StageUpdatedAt    int64    `json:"stageUpdatedAt" gorm:"column:stage_updated_at;not null;default:0"`
	Pinned            bool     `json:"pinned" gorm:"column:pinned;not null;default:false"`
}

type Section struct {
	Key   string `json:"key"`
	Label string `json:"label"`
	Text  string `json:"text"`
}

type Resume struct {
	ID       int64     `json:"id"`
	Name     string    `json:"name"`
	Phone    string    `json:"phone"`
	Email    string    `json:"email"`
	Sections []Section `json:"sections"`
	Text     string    `json:"text"`
	URL      string    `json:"url"`
	Source   string    `json:"source"`
	Label    string    `json:"label"`
	IsActive bool      `json:"isActive"`
	SyncedAt int64     `json:"syncedAt"`
	// TemplateID 是模板标识：内置为 preset:*，用户模板为数字 id 的字符串形式。
	TemplateID string `json:"templateId"`
	// Style 永远读出完整 16 个字段（见 ResolveStyle），前端不必再兜底。
	Style *TemplateStyle `json:"style"`
	// Doc 仅存在于手动编辑 / 模板生成的版本上，保留结构化内容以便原样再编辑。
	Doc *TemplateDoc `json:"doc"`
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
	// ClientOpID 是扩展离线队列条目的幂等键：响应丢失重试时同一条不重复计数（空=旧客户端无幂等键）
	ClientOpID string `gorm:"column:client_op_id;not null;default:''"`
}

func (visitRecord) TableName() string { return "visits" }

type settingRecord struct {
	Key   string `gorm:"primaryKey;column:key"`
	Value string `gorm:"column:value;not null;default:''"`
}

func (settingRecord) TableName() string { return "settings" }

type resumeRecord struct {
	ID         int64     `gorm:"primaryKey;autoIncrement;column:id"`
	Name       string    `gorm:"column:name;not null;default:''"`
	Phone      string    `gorm:"column:phone;not null;default:''"`
	Email      string    `gorm:"column:email;not null;default:''"`
	Sections   []Section `gorm:"column:sections;serializer:json;not null;default:'[]'"`
	Text       string    `gorm:"column:text;not null;default:''"`
	URL        string    `gorm:"column:url;not null;default:''"`
	Source     string    `gorm:"column:source;not null;default:'boss'"`
	Label      string    `gorm:"column:label;not null;default:''"`
	IsActive   bool      `gorm:"column:is_active;not null;default:false"`
	SyncedAt   int64     `gorm:"column:synced_at;not null"`
	Doc        string    `gorm:"column:doc;not null;default:''"`
	TemplateID string    `gorm:"column:template_id;not null;default:''"`
	Style      string    `gorm:"column:style;not null;default:''"`
}

func (resumeRecord) TableName() string { return "resumes" }

// schema 每张表写在一行里：AutoMigrate 的 SQLite 迁移器按逗号拆多行 DDL 会丢列，
// 老库（早期手写 DDL）一旦触发重建就把 NOT NULL 列写成 NULL（first_seen 报错）。
// 建表交给这里的 DDL，结构变更时在这里加列，并配合 ensureColumns 平滑升级老库。
const schema = `
CREATE TABLE IF NOT EXISTS jobs (id TEXT PRIMARY KEY, source TEXT NOT NULL DEFAULT 'boss', title TEXT NOT NULL DEFAULT '', salary TEXT NOT NULL DEFAULT '', company TEXT NOT NULL DEFAULT '', meta TEXT NOT NULL DEFAULT '[]', tags TEXT NOT NULL DEFAULT '[]', description TEXT NOT NULL DEFAULT '', url TEXT NOT NULL DEFAULT '', visits INTEGER NOT NULL DEFAULT 0, first_seen INTEGER NOT NULL, last_seen INTEGER NOT NULL, match_level TEXT NOT NULL DEFAULT '', match_gaps TEXT NOT NULL DEFAULT '[]', match_transferable TEXT NOT NULL DEFAULT '[]', last_greeting TEXT NOT NULL DEFAULT '', greeting_updated_at INTEGER NOT NULL DEFAULT 0, stage TEXT NOT NULL DEFAULT '', note TEXT NOT NULL DEFAULT '', stage_updated_at INTEGER NOT NULL DEFAULT 0, pinned INTEGER NOT NULL DEFAULT 0);
CREATE INDEX IF NOT EXISTS idx_jobs_last_seen ON jobs(last_seen DESC);
CREATE TABLE IF NOT EXISTS visits (id INTEGER PRIMARY KEY AUTOINCREMENT, job_id TEXT NOT NULL, visited_at INTEGER NOT NULL, client_op_id TEXT NOT NULL DEFAULT '');
CREATE INDEX IF NOT EXISTS idx_visits_job ON visits(job_id);
CREATE INDEX IF NOT EXISTS idx_visits_visited_at ON visits(visited_at);
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL DEFAULT '');
CREATE TABLE IF NOT EXISTS providers (id TEXT PRIMARY KEY, preset_id TEXT NOT NULL DEFAULT '', name TEXT NOT NULL DEFAULT '', kind TEXT NOT NULL DEFAULT 'openai', base_url TEXT NOT NULL DEFAULT '', api_key TEXT NOT NULL DEFAULT '', models TEXT NOT NULL DEFAULT '[]', default_model TEXT NOT NULL DEFAULT '', updated_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS resumes (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL DEFAULT '', phone TEXT NOT NULL DEFAULT '', email TEXT NOT NULL DEFAULT '', sections TEXT NOT NULL DEFAULT '[]', text TEXT NOT NULL DEFAULT '', url TEXT NOT NULL DEFAULT '', source TEXT NOT NULL DEFAULT 'boss', label TEXT NOT NULL DEFAULT '', is_active INTEGER NOT NULL DEFAULT 0, synced_at INTEGER NOT NULL, doc TEXT NOT NULL DEFAULT '', template_id TEXT NOT NULL DEFAULT '', style TEXT NOT NULL DEFAULT '');
CREATE TABLE IF NOT EXISTS resume_templates (id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL DEFAULT '', doc TEXT NOT NULL DEFAULT '{}', style TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS job_events (id INTEGER PRIMARY KEY AUTOINCREMENT, job_id TEXT NOT NULL, kind TEXT NOT NULL DEFAULT '', from_stage TEXT NOT NULL DEFAULT '', to_stage TEXT NOT NULL DEFAULT '', note TEXT NOT NULL DEFAULT '', at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS idx_job_events_job ON job_events(job_id, at DESC);
`

type columnSpec struct {
	name string
	ddl  string
}

var jobMigrations = []columnSpec{
	{name: "source", ddl: "TEXT NOT NULL DEFAULT 'boss'"},
	{name: "match_level", ddl: "TEXT NOT NULL DEFAULT ''"},
	{name: "match_gaps", ddl: "TEXT NOT NULL DEFAULT '[]'"},
	{name: "match_transferable", ddl: "TEXT NOT NULL DEFAULT '[]'"},
	{name: "last_greeting", ddl: "TEXT NOT NULL DEFAULT ''"},
	{name: "greeting_updated_at", ddl: "INTEGER NOT NULL DEFAULT 0"},
	{name: "stage", ddl: "TEXT NOT NULL DEFAULT ''"},
	{name: "note", ddl: "TEXT NOT NULL DEFAULT ''"},
	{name: "stage_updated_at", ddl: "INTEGER NOT NULL DEFAULT 0"},
	{name: "pinned", ddl: "INTEGER NOT NULL DEFAULT 0"},
}

var resumeMigrations = []columnSpec{
	{name: "source", ddl: "TEXT NOT NULL DEFAULT 'boss'"},
	{name: "label", ddl: "TEXT NOT NULL DEFAULT ''"},
	{name: "is_active", ddl: "INTEGER NOT NULL DEFAULT 0"},
	{name: "doc", ddl: "TEXT NOT NULL DEFAULT ''"},
	{name: "template_id", ddl: "TEXT NOT NULL DEFAULT ''"},
	{name: "style", ddl: "TEXT NOT NULL DEFAULT ''"},
}

var templateMigrations = []columnSpec{
	{name: "style", ddl: "TEXT NOT NULL DEFAULT ''"},
}

var visitMigrations = []columnSpec{
	{name: "client_op_id", ddl: "TEXT NOT NULL DEFAULT ''"},
}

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
	// DB 含简历联系方式等个人信息：文件权限收紧到仅当前用户（WAL/SHM 同理）。主文件收紧失败向上抛，
	// 否则带着宽权限继续跑；-wal/-shm 可能尚不存在，只忽略不存在错误。
	for _, suffix := range []string{"", "-wal", "-shm"} {
		if err := os.Chmod(path+suffix, 0o600); err != nil && !os.IsNotExist(err) {
			_ = sqlDB.Close()
			return nil, fmt.Errorf("收紧数据库文件权限失败: %w", err)
		}
	}
	st := &Store{db: db}
	if err := st.ensureColumns("jobs", jobMigrations); err != nil {
		_ = sqlDB.Close()
		return nil, err
	}
	if err := st.ensureColumns("resumes", resumeMigrations); err != nil {
		_ = sqlDB.Close()
		return nil, err
	}
	if err := st.ensureColumns("resume_templates", templateMigrations); err != nil {
		_ = sqlDB.Close()
		return nil, err
	}
	if err := st.ensureColumns("visits", visitMigrations); err != nil {
		_ = sqlDB.Close()
		return nil, err
	}
	// visit 幂等键唯一索引建在列补齐之后；部分索引只约束带键的行
	if err := db.Exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_visits_client_op ON visits(client_op_id) WHERE client_op_id <> ''").Error; err != nil {
		_ = sqlDB.Close()
		return nil, err
	}
	// 老库可能还缺 is_active 列（上面刚补齐），该索引必须建在列补齐之后
	if err := db.Exec("CREATE INDEX IF NOT EXISTS idx_resumes_active_synced ON resumes(is_active, synced_at DESC, id DESC)").Error; err != nil {
		_ = sqlDB.Close()
		return nil, err
	}
	return st, nil
}

func (s *Store) ensureColumns(table string, cols []columnSpec) error {
	var rows []struct {
		Name string `gorm:"column:name"`
	}
	if err := s.db.Raw(fmt.Sprintf("PRAGMA table_info(%s)", table)).Scan(&rows).Error; err != nil {
		return err
	}
	existing := make(map[string]struct{}, len(rows))
	for _, r := range rows {
		existing[strings.ToLower(r.Name)] = struct{}{}
	}
	for _, col := range cols {
		if _, ok := existing[strings.ToLower(col.name)]; ok {
			continue
		}
		stmt := fmt.Sprintf("ALTER TABLE %s ADD COLUMN %s %s", table, col.name, col.ddl)
		if err := s.db.Exec(stmt).Error; err != nil {
			return fmt.Errorf("migrate %s.%s: %w", table, col.name, err)
		}
	}
	return nil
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
	if job.LastSeen <= 0 || job.LastSeen > now {
		job.LastSeen = now
	}
	// FirstSeen 未给（增量上报常见）时跟随 LastSeen，而不是抬到 now——
	// 否则 LastSeen 会被连带抬高，老岗位的过期淘汰与时间断言全部失效。
	if job.FirstSeen <= 0 || job.FirstSeen > job.LastSeen {
		job.FirstSeen = job.LastSeen
	}
	// 服务端托管字段不接受上报方赋值：批量上报整行绑定时，伪造 stage/pinned
	// 能让岗位被 Prune 永久保护；匹配评估/打招呼语只能由本机生成流程写入。
	job.Visits = 0
	job.Stage = ""
	job.Pinned = false
	job.MatchLevel = ""
	job.MatchGaps = []string{}
	job.MatchTransferable = []string{}
	job.LastGreeting = ""
	job.GreetingUpdatedAt = 0
	job.Note = ""
	job.StageUpdatedAt = 0
	// 来源：老扩展不带 source 时按 boss 落库；已经入库的岗位不会因为
	// 后续只带标题/薪资的增量上报被改回 boss。
	hasSource := strings.TrimSpace(job.Source) != ""
	job.Source = NormalizeJobSource(job.Source)
	job.Meta = orEmpty(job.Meta)
	job.Tags = orEmpty(job.Tags)
	job.MatchGaps = orEmpty(job.MatchGaps)
	job.MatchTransferable = orEmpty(job.MatchTransferable)

	updates := map[string]any{
		"title":       gorm.Expr("CASE WHEN excluded.title <> '' THEN excluded.title ELSE jobs.title END"),
		"salary":      gorm.Expr("CASE WHEN excluded.salary <> '' THEN excluded.salary ELSE jobs.salary END"),
		"company":     gorm.Expr("CASE WHEN excluded.company <> '' THEN excluded.company ELSE jobs.company END"),
		"meta":        gorm.Expr("CASE WHEN excluded.meta <> '[]' THEN excluded.meta ELSE jobs.meta END"),
		"tags":        gorm.Expr("CASE WHEN excluded.tags <> '[]' THEN excluded.tags ELSE jobs.tags END"),
		"description": gorm.Expr("CASE WHEN excluded.description <> '' THEN excluded.description ELSE jobs.description END"),
		"url":         gorm.Expr("CASE WHEN excluded.url <> '' THEN excluded.url ELSE jobs.url END"),
		"last_seen":   gorm.Expr("MAX(jobs.last_seen, excluded.last_seen)"),
	}
	if hasSource {
		updates["source"] = gorm.Expr("excluded.source")
	}

	// 抓空的字段不覆盖库里的旧值，也不覆盖已落库的匹配度评估、打招呼语与求职进度
	return s.db.Clauses(clause.OnConflict{
		Columns:   []clause.Column{{Name: "id"}},
		DoUpdates: clause.Assignments(updates),
	}).Create(&job).Error
}

// NormalizeJobSource 把来源收敛到支持的三个站点；未知值按 boss 处理，
// 与 jobs.source 的列默认值保持一致，老扩展上报不带 source 时也能写对。
func NormalizeJobSource(value string) string {
	switch strings.ToLower(strings.TrimSpace(value)) {
	case "liepin":
		return "liepin"
	case "zhilian":
		return "zhilian"
	default:
		return "boss"
	}
}

// 若该岗位尚未入库，UPDATE 影响行数为 0 且不返回错误。
// SaveJobGreetingOnly 只落打招呼语正文，不动 match_level / match_gaps / match_transferable。
// 评估失败（模型没返回可解析结果）时用它：否则会把一个伪造的匹配度写进库，
// 覆盖用户之前真实评估过的结果。

func (s *Store) SaveJobGreetingOnly(jobID, greeting string, at int64) error {
	jobID = strings.TrimSpace(jobID)
	if jobID == "" {
		return errors.New("jobID 不能为空")
	}
	if at == 0 {
		at = nowMillis()
	}
	// 与 stage 推进、事件记录放在同一事务：两步分开时崩溃会留下「已生成未推进」的不一致
	return s.db.Transaction(func(tx *gorm.DB) error {
		if err := tx.Model(&Job{}).Where("id = ?", jobID).
			Select("last_greeting", "greeting_updated_at").
			Updates(Job{
				LastGreeting:      greeting,
				GreetingUpdatedAt: at,
			}).Error; err != nil {
			return err
		}
		return s.advanceStageAfterGreetingTx(tx, jobID, at)
	})
}

func (s *Store) SaveJobGreeting(jobID, level string, gaps, transferable []string, greeting string, at int64) error {
	jobID = strings.TrimSpace(jobID)
	if jobID == "" {
		return errors.New("jobID 不能为空")
	}
	level = strings.TrimSpace(level)
	switch level {
	case "", "high", "medium", "low":
	default:
		// 未知等级不伪造 medium（会覆盖真实评估）：落空，视为无评估结果
		level = ""
	}
	if at == 0 {
		at = nowMillis()
	}
	return s.db.Transaction(func(tx *gorm.DB) error {
		if err := tx.Model(&Job{}).Where("id = ?", jobID).
			Select("match_level", "match_gaps", "match_transferable", "last_greeting", "greeting_updated_at").
			Updates(Job{
				MatchLevel:        level,
				MatchGaps:         orEmpty(gaps),
				MatchTransferable: orEmpty(transferable),
				LastGreeting:      greeting,
				GreetingUpdatedAt: at,
			}).Error; err != nil {
			return err
		}
		return s.advanceStageAfterGreetingTx(tx, jobID, at)
	})
}

// AddVisit 记一次访问并累加计数。clientOpID 非空时幂等：同一幂等键重复提交直接成功返回、不重复计数
// （扩展在超时丢响应时会重试同一条队列记录，服务端已提交的那次不能被数第二遍）。
func (s *Store) AddVisit(jobID string, at int64, clientOpID string) error {
	jobID = strings.TrimSpace(jobID)
	if jobID == "" {
		return errors.New("jobID 不能为空")
	}
	now := nowMillis()
	if at <= 0 || at > now {
		at = now
	}
	return s.db.Transaction(func(tx *gorm.DB) error {
		// 岗位不存在时不写孤儿访次行（旧实现更新 0 行不报错、直接插入 visits）
		var existing Job
		if err := tx.Select("id").Where("id = ?", jobID).First(&existing).Error; err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return ErrJobNotFound
			}
			return err
		}
		if clientOpID != "" {
			var existingVisit visitRecord
			if err := tx.Select("id").Where("client_op_id = ?", clientOpID).First(&existingVisit).Error; err == nil {
				return nil // 已计过数：幂等成功返回
			} else if !errors.Is(err, gorm.ErrRecordNotFound) {
				return err
			}
		}
		if err := tx.Create(&visitRecord{JobID: jobID, VisitedAt: at, ClientOpID: clientOpID}).Error; err != nil {
			return err
		}
		return tx.Model(&Job{}).Where("id = ?", jobID).Updates(map[string]any{
			"visits":    gorm.Expr("visits + 1"),
			"last_seen": gorm.Expr("MAX(last_seen, ?)", at),
		}).Error
	})
}

// ListJobs 返回岗位列表。置顶与已进入流程的岗位不受 maxJobs 上限约束：
// 它们若被更新的浏览记录挤出列表，看板列、漏斗统计与聊天焦点岗位都会对不上。
func (s *Store) ListJobs(limit int) ([]Job, error) {
	if limit <= 0 || limit > maxJobs {
		limit = maxJobs
	}

	// 两段查询放进同一事务：单连接下天然串行，但显式事务避免「受保护集合变了又被第二段重复查到」的跨查询不一致。
	// 排序加 id 稳定次序键：同一毫秒时间戳的岗位在裁剪/截断边界上去留不再随机。
	var jobs []Job
	if err := s.db.Transaction(func(tx *gorm.DB) error {
		protected := make([]Job, 0, 16)
		if err := tx.
			Where("pinned = ? OR (stage <> '' AND stage <> ?)", true, StageIgnored).
			Order("pinned DESC, last_seen DESC, id ASC").
			Find(&protected).Error; err != nil {
			return err
		}

		jobs = make([]Job, 0, limit)
		jobs = append(jobs, protected...)

		if remaining := limit - len(jobs); remaining > 0 {
			recent := make([]Job, 0, remaining)
			// 用 NOT EXISTS 而非拼 ID 列表 NOT IN：受保护岗位很多时后者会撞 SQLite 变量上限
			query := tx.Order("last_seen DESC, id ASC").Limit(remaining).
				Where("NOT EXISTS (SELECT 1 FROM jobs AS pj WHERE pj.id = jobs.id AND (pj.pinned = ? OR (pj.stage <> '' AND pj.stage <> ?)))", true, StageIgnored)
			if err := query.Find(&recent).Error; err != nil {
				return err
			}
			jobs = append(jobs, recent...)
		}
		return nil
	}); err != nil {
		return nil, err
	}
	// 受保护岗位全量返回（注释承诺的不受上限约束）：不在此处截断，否则超限的
	// 流程内岗位会从全部界面静默消失，且总返回数与 limit 语义对不上。

	for i := range jobs {
		jobs[i].Meta = orEmpty(jobs[i].Meta)
		jobs[i].Tags = orEmpty(jobs[i].Tags)
		jobs[i].MatchGaps = orEmpty(jobs[i].MatchGaps)
		jobs[i].MatchTransferable = orEmpty(jobs[i].MatchTransferable)
	}
	return jobs, nil
}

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
	job.Source = NormalizeJobSource(job.Source)
	job.Meta = orEmpty(job.Meta)
	job.Tags = orEmpty(job.Tags)
	job.MatchGaps = orEmpty(job.MatchGaps)
	job.MatchTransferable = orEmpty(job.MatchTransferable)
	return &job, nil
}

func recordToResume(rec resumeRecord) Resume {
	source := rec.Source
	if source == "" {
		source = "boss"
	}
	var doc *TemplateDoc
	if strings.TrimSpace(rec.Doc) != "" {
		var parsed TemplateDoc
		if err := json.Unmarshal([]byte(rec.Doc), &parsed); err == nil {
			parsed.Normalize()
			doc = &parsed
		} else {
			// 损坏的 doc/style 不能静默变空：后续保存会用回退内容覆盖原始数据，先把行号打进日志
			log.Printf("简历 %d 的 doc JSON 损坏（已回退为空文档）: %v", rec.ID, err)
		}
	}
	var style *TemplateStyle
	if strings.TrimSpace(rec.Style) != "" {
		var parsed TemplateStyle
		if err := json.Unmarshal([]byte(rec.Style), &parsed); err == nil {
			style = &parsed
		} else {
			log.Printf("简历 %d 的 style JSON 损坏（已回退默认样式）: %v", rec.ID, err)
		}
	}
	resolved := ResolveStyle(rec.TemplateID, style)
	return Resume{
		ID:         rec.ID,
		Name:       rec.Name,
		Phone:      rec.Phone,
		Email:      rec.Email,
		Sections:   orEmptySections(rec.Sections),
		Text:       rec.Text,
		URL:        rec.URL,
		Source:     source,
		Label:      rec.Label,
		IsActive:   rec.IsActive,
		SyncedAt:   rec.SyncedAt,
		TemplateID: rec.TemplateID,
		Style:      &resolved,
		Doc:        doc,
	}
}

func (s *Store) SaveResume(resume Resume) error {
	_, err := s.SaveResumeWithID(resume)
	return err
}

// maxResumeSections 上限：字段级上限由 API 层校验，这里兜底防分区数量失控落盘
const maxResumeSections = 64

func resumeHasContent(resume Resume) bool {
	if strings.TrimSpace(resume.Text) != "" {
		return true
	}
	for _, section := range resume.Sections {
		if strings.TrimSpace(section.Text) != "" {
			return true
		}
	}
	return resume.Doc != nil && resume.Doc.HasContent()
}

func (s *Store) SaveResumeWithID(resume Resume) (*Resume, error) {
	// 空简历不能覆盖当前活动简历：持令牌客户端发 {} 会在同一事务里停用全部旧活动版、新建空活动版，
	// 后续打招呼/聊天上下文全走空简历。至少要有一项真实内容。
	if !resumeHasContent(resume) {
		return nil, fmt.Errorf("%w: 内容为空", ErrInvalidResume)
	}
	if len(resume.Sections) > maxResumeSections {
		return nil, fmt.Errorf("%w: 分区过多（超过 %d 个）", ErrInvalidResume, maxResumeSections)
	}
	// 时间钳制：未来时间会让这份简历长期排在 LatestResume 最前；负数同样非法
	nowMs := nowMillis()
	if resume.SyncedAt <= 0 || resume.SyncedAt > nowMs+60_000 {
		resume.SyncedAt = nowMs
	}
	source := strings.TrimSpace(resume.Source)
	if source == "" {
		source = "boss"
	}
	label := strings.TrimSpace(resume.Label)
	if label == "" && source == "boss" {
		label = "BOSS 在线简历"
	}
	rec := resumeRecord{
		Name:       resume.Name,
		Phone:      resume.Phone,
		Email:      resume.Email,
		Sections:   orEmptySections(resume.Sections),
		Text:       resume.Text,
		URL:        resume.URL,
		Source:     source,
		Label:      label,
		IsActive:   true,
		SyncedAt:   resume.SyncedAt,
		TemplateID: strings.TrimSpace(resume.TemplateID),
	}
	if resume.Doc != nil {
		doc := *resume.Doc
		doc.Normalize()
		raw, err := json.Marshal(doc)
		if err != nil {
			return nil, err
		}
		rec.Doc = string(raw)
	}
	// 样式按当前值存成快照：之后内置预设再调整，也不影响已保存的版本。
	if resume.Style != nil {
		style := ResolveStyle(rec.TemplateID, resume.Style)
		raw, err := json.Marshal(style)
		if err != nil {
			return nil, err
		}
		rec.Style = string(raw)
	}
	err := s.db.Transaction(func(tx *gorm.DB) error {
		if err := tx.Model(&resumeRecord{}).Where("is_active = ?", true).Update("is_active", false).Error; err != nil {
			return err
		}
		return tx.Create(&rec).Error
	})
	if err != nil {
		return nil, err
	}
	saved := recordToResume(rec)
	return &saved, nil
}

// SaveResumeDesign 只更新一条已保存简历的模板与样式，不新增版本。
// 样式按当前值存成快照；旧行没有样式时仍由 recordToResume 从模板 ID / classic 补全。
func (s *Store) SaveResumeDesign(id int64, templateID string, style TemplateStyle) (*Resume, error) {
	if id <= 0 {
		return nil, errors.New("无效的简历 ID")
	}
	templateID = strings.TrimSpace(templateID)
	resolved := ResolveStyle(templateID, &style)
	raw, err := json.Marshal(resolved)
	if err != nil {
		return nil, err
	}
	res := s.db.Model(&resumeRecord{}).Where("id = ?", id).Updates(map[string]any{
		"template_id": templateID,
		"style":       string(raw),
	})
	if res.Error != nil {
		return nil, res.Error
	}
	if res.RowsAffected == 0 {
		return nil, errors.New("简历版本不存在")
	}
	var rec resumeRecord
	if err := s.db.Where("id = ?", id).First(&rec).Error; err != nil {
		return nil, err
	}
	out := recordToResume(rec)
	return &out, nil
}

func (s *Store) LatestResume() (*Resume, error) {
	var rec resumeRecord
	err := s.db.Where("is_active = ?", true).Order("synced_at DESC, id DESC").First(&rec).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		err = s.db.Order("synced_at DESC, id DESC").First(&rec).Error
	}
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	out := recordToResume(rec)
	return &out, nil
}

func (s *Store) ListResumes() ([]Resume, error) {
	var recs []resumeRecord
	if err := s.db.Order("synced_at DESC, id DESC").Limit(maxResumes).Find(&recs).Error; err != nil {
		return nil, err
	}
	out := make([]Resume, 0, len(recs))
	for _, rec := range recs {
		out = append(out, recordToResume(rec))
	}
	return out, nil
}

func (s *Store) SetActiveResume(id int64) error {
	if id <= 0 {
		return errors.New("无效的简历 ID")
	}
	return s.db.Transaction(func(tx *gorm.DB) error {
		var count int64
		if err := tx.Model(&resumeRecord{}).Where("id = ?", id).Count(&count).Error; err != nil {
			return err
		}
		if count == 0 {
			return errors.New("简历版本不存在")
		}
		if err := tx.Model(&resumeRecord{}).Where("is_active = ?", true).Update("is_active", false).Error; err != nil {
			return err
		}
		return tx.Model(&resumeRecord{}).Where("id = ?", id).Update("is_active", true).Error
	})
}

func (s *Store) DeleteResume(id int64) error {
	if id <= 0 {
		return errors.New("无效的简历 ID")
	}
	return s.db.Transaction(func(tx *gorm.DB) error {
		var rec resumeRecord
		if err := tx.Where("id = ?", id).First(&rec).Error; err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return errors.New("简历版本不存在")
			}
			return err
		}
		if err := tx.Where("id = ?", id).Delete(&resumeRecord{}).Error; err != nil {
			return err
		}
		if rec.IsActive {
			var next resumeRecord
			err := tx.Order("synced_at DESC, id DESC").First(&next).Error
			if err != nil {
				if errors.Is(err, gorm.ErrRecordNotFound) {
					return nil
				}
				return err
			}
			return tx.Model(&resumeRecord{}).Where("id = ?", next.ID).Update("is_active", true).Error
		}
		return nil
	})
}

func (s *Store) Prune(now time.Time) error {
	cutoff := cutoffMillis(now)
	return s.db.Transaction(func(tx *gorm.DB) error {
		if err := tx.Where("visited_at < ?", cutoff).Delete(&visitRecord{}).Error; err != nil {
			return err
		}
		if err := s.pruneJobs(tx, cutoff); err != nil {
			return err
		}
		keepResumes := tx.Model(&resumeRecord{}).Select("id").Order("is_active DESC, synced_at DESC, id DESC").Limit(maxResumes)
		return tx.Where("id NOT IN (?) AND is_active = ?", keepResumes, false).Delete(&resumeRecord{}).Error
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

func (s *Store) SaveProviderModels(id string, models []string) error {
	return s.db.Model(&Provider{}).Where("id = ?", id).
		Select("models", "updated_at").
		Updates(Provider{Models: orEmpty(models), UpdatedAt: nowMillis()}).Error
}

// ClearLegacyProviders 清除 DB providers 表里的历史明文密钥。
// 文件存储迁移（MigrateFromDB）回读校验成功后调用；产品代码已不再写这张表。
func (s *Store) ClearLegacyProviders() error {
	return s.db.Where("1 = 1").Delete(&Provider{}).Error
}

// ── 更新前的数据库快照（原 backup.go）──

// keepBackups 是备份目录里保留的份数：更新前一份，出问题时往回翻几次够用。
const keepBackups = 3

// BackupTo 把当前库快照到 dir，文件名带 label 与时间戳（加随机短后缀免同秒重试撞名），返回快照路径。
// 只保留最新 keepBackups 份本程序生成的备份（按文件名里的时间戳排序）。
func (s *Store) BackupTo(dir, label string) (string, error) {
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return "", err
	}
	if err := os.Chmod(dir, 0o700); err != nil {
		return "", fmt.Errorf("收紧备份目录权限失败: %w", err)
	}
	var suffixBytes [3]byte
	if _, err := rand.Read(suffixBytes[:]); err != nil {
		return "", fmt.Errorf("生成备份文件名失败: %w", err)
	}
	name := fmt.Sprintf("%s-%s-%s.db", sanitizeLabel(label), time.Now().Format("20060102-150405"), hex.EncodeToString(suffixBytes[:]))
	path := filepath.Join(dir, name)
	// VACUUM INTO 要求目标不存在；唯一名保证不会先删掉上一份同标签备份再失败
	if err := s.db.Exec("VACUUM INTO ?", path).Error; err != nil {
		return "", fmt.Errorf("备份数据库: %w", err)
	}
	if err := os.Chmod(path, 0o600); err != nil {
		return "", fmt.Errorf("收紧备份文件权限失败: %w", err)
	}
	pruneBackups(dir, keepBackups, path)
	return path, nil
}

// sanitizeLabel 让 label 能安全出现在文件名里。
func sanitizeLabel(label string) string {
	label = strings.TrimSpace(label)
	if label == "" {
		return "backup"
	}
	var b strings.Builder
	for _, r := range label {
		switch {
		case r >= 'a' && r <= 'z', r >= 'A' && r <= 'Z', r >= '0' && r <= '9', r == '.', r == '-', r == '_':
			b.WriteRune(r)
		default:
			b.WriteRune('-')
		}
	}
	return strings.Trim(b.String(), "-")
}

var backupNameRe = regexp.MustCompile(`-(\d{8}-\d{6})(?:-[0-9a-f]{4,})?\.db$`)

// pruneBackups 只清本程序生成的备份（文件名末尾带 YYYYMMDD-HHMMSS 时间戳），按时间戳倒序保留 keep 份。
// 目录里无关的 .db 文件不碰；刚生成的 excludePath 永不删（标签字典序更大时旧实现会先把新快照删掉）。
func pruneBackups(dir string, keep int, excludePath string) {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return
	}
	type candidate struct {
		name string
		ts   string
	}
	var candidates []candidate
	for _, e := range entries {
		if e.IsDir() {
			continue
		}
		match := backupNameRe.FindStringSubmatch(e.Name())
		if match == nil {
			continue
		}
		candidates = append(candidates, candidate{name: e.Name(), ts: match[1]})
	}
	sort.Slice(candidates, func(i, j int) bool {
		if candidates[i].ts != candidates[j].ts {
			return candidates[i].ts > candidates[j].ts
		}
		return candidates[i].name > candidates[j].name
	})
	for i := keep; i < len(candidates); i++ {
		full := filepath.Join(dir, candidates[i].name)
		if full == excludePath {
			continue
		}
		_ = os.Remove(full)
	}
}

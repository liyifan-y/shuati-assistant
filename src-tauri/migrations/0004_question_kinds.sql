-- 0004_question_kinds.sql — 新增题型：判断题（true_false）、简答题（short_answer）
-- 并补充章节计数用的覆盖索引（目录树一次聚合查询）。
-- 注意：questions 表的 CHECK 约束需要重建表（同 0002）。db.rs 的迁移执行器会在迁移期间
-- 临时关闭外键，迁移完成后执行 PRAGMA foreign_key_check，因此子表不受影响。

CREATE TABLE questions_new (
  id TEXT PRIMARY KEY,
  chapter_id TEXT NOT NULL REFERENCES chapters(id) ON DELETE CASCADE,
  display_no TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('single_choice', 'multiple_choice', 'true_false', 'calculation', 'comprehensive', 'short_answer', 'unsupported')),
  stem TEXT NOT NULL,
  correct_keys_json TEXT NOT NULL DEFAULT '[]',
  explanation TEXT,
  review_status TEXT NOT NULL DEFAULT 'pending' CHECK (review_status IN ('pending', 'confirmed', 'flagged')),
  warnings_json TEXT NOT NULL DEFAULT '[]',
  confidence REAL,
  sort_index INTEGER NOT NULL DEFAULT 0,
  revision INTEGER NOT NULL DEFAULT 0,
  origin TEXT NOT NULL DEFAULT 'ai',
  origin_job_id TEXT,
  deleted_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

INSERT INTO questions_new(id, chapter_id, display_no, kind, stem, correct_keys_json, explanation, review_status, warnings_json, confidence, sort_index, revision, origin, origin_job_id, deleted_at, created_at, updated_at)
SELECT id, chapter_id, display_no, kind, stem, correct_keys_json, explanation, review_status, warnings_json, confidence, sort_index, revision, origin, origin_job_id, deleted_at, created_at, updated_at
FROM questions;

DROP TABLE questions;
ALTER TABLE questions_new RENAME TO questions;

CREATE INDEX idx_questions_chapter ON questions(chapter_id, sort_index);
CREATE INDEX idx_questions_status ON questions(review_status);
-- 目录树 / 统计按章节聚合计数（已确认、待校对、标疑）时走覆盖索引，避免逐章扫表
CREATE INDEX idx_questions_chapter_review ON questions(chapter_id, review_status, deleted_at);

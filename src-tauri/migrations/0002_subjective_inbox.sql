-- 0002_subjective_inbox.sql — 主观题（计算分析题/综合题）、主观题作答文本、章节上传收件箱
-- 注意：questions 表的 CHECK 约束需要重建表。db.rs 的迁移执行器会在迁移期间临时关闭外键，
-- 迁移完成后执行 PRAGMA foreign_key_check，因此子表（options/sources/versions/attempts...）不受影响。

-- 1) 作答记录：主观题可保存考生自己写的答案（仅本机）
ALTER TABLE attempts ADD COLUMN user_answer TEXT;

-- 2) 题目类型新增 calculation / comprehensive
CREATE TABLE questions_new (
  id TEXT PRIMARY KEY,
  chapter_id TEXT NOT NULL REFERENCES chapters(id) ON DELETE CASCADE,
  display_no TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('single_choice', 'multiple_choice', 'calculation', 'comprehensive', 'unsupported')),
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

-- 3) 上传收件箱：用户在题库页按章节上传题目 PDF / 答案 PDF，等待助手解析入库
CREATE TABLE inbox_uploads (
  id TEXT PRIMARY KEY,
  chapter_id TEXT NOT NULL REFERENCES chapters(id) ON DELETE CASCADE,
  question_file_name TEXT NOT NULL,
  question_stored_path TEXT NOT NULL,
  question_byte_size INTEGER NOT NULL DEFAULT 0,
  answer_file_name TEXT,
  answer_stored_path TEXT,
  answer_byte_size INTEGER,
  note TEXT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'done')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  processed_at TEXT
);
CREATE INDEX idx_inbox_uploads_chapter ON inbox_uploads(chapter_id, created_at);
CREATE INDEX idx_inbox_uploads_status ON inbox_uploads(status, created_at);

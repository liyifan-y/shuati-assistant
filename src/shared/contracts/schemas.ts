/**
 * 运行时 schema 校验（zod）。与 Rust 侧 domain 校验规则保持镜像；
 * 用于：AI 响应校验、前端表单草稿校验、单测中验证 DTO 契约。
 */
import { z } from 'zod';
import {
  QUESTION_KINDS,
  REVIEW_STATUSES,
  SOURCE_ROLES,
  WARNING_CODES,
  type QuestionDto,
  type QuestionKind,
  type WarningCode,
} from './domain';

export const warningCodeSchema = z.enum(WARNING_CODES as unknown as [WarningCode, ...WarningCode[]]);
export const questionKindSchema = z.enum(QUESTION_KINDS as unknown as [QuestionKind, ...QuestionKind[]]);
export const reviewStatusSchema = z.enum(REVIEW_STATUSES as unknown as [QuestionDto['reviewStatus'], ...QuestionDto['reviewStatus'][]])
  ;
export const sourceRoleSchema = z.enum(SOURCE_ROLES as unknown as [QuestionDto['sources'][number]['role'], ...QuestionDto['sources'][number]['role'][]]);

export const sourceRefSchema = z
  .object({
    sourceId: z.string().min(1),
    role: sourceRoleSchema,
    pageStart: z.number().int().min(1),
    pageEnd: z.number().int().min(1),
    excerpt: z.string().nullable(),
  })
  .superRefine((v, ctx) => {
    if (v.pageEnd < v.pageStart) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['pageEnd'], message: 'pageEnd 不能小于 pageStart' });
    }
  });

export const questionOptionSchema = z.object({
  key: z.string().trim().min(1, '选项标识不能为空').max(8, '选项标识过长'),
  text: z.string().trim().min(1, '选项内容不能为空'),
  sortIndex: z.number().int().min(0),
});

export const questionDtoSchema = z
  .object({
    id: z.string().min(1),
    chapterId: z.string().min(1),
    displayNo: z.string().trim().min(1, '题号不能为空'),
    kind: questionKindSchema,
    stem: z.string().trim().min(1, '题干不能为空'),
    options: z.array(questionOptionSchema),
    correctKeys: z.array(z.string()),
    explanation: z.string().nullable(),
    reviewStatus: reviewStatusSchema,
    warnings: z.array(warningCodeSchema),
    confidence: z.number().min(0).max(1).nullable(),
    sources: z.array(sourceRefSchema).min(1, '题目必须至少有一个原文来源页'),
    revision: z.number().int().min(0),
    updatedAt: z.string().min(1),
  })
  .superRefine((q, ctx) => {
    const keys = q.options.map((o) => o.key.trim().toUpperCase());
    if (new Set(keys).size !== keys.length) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['options'], message: 'duplicate_option_key' });
    }
    const correct = q.correctKeys.map((k) => k.trim().toUpperCase());
    if (new Set(correct).size !== correct.length) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['correctKeys'], message: '答案 key 重复' });
    }
    if (q.kind === 'single_choice' && correct.length > 1) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['correctKeys'], message: '单选题不能有多个正确答案' });
    }
    if (q.kind === 'true_false' && correct.length > 1) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['correctKeys'], message: '判断题只能有一个正确答案（T 或 F）' });
    }
  });

export type SafeParseResult<T> = { ok: true; value: T } | { ok: false; errors: string[] };

export function safeParseQuestionDto(input: unknown): SafeParseResult<QuestionDto> {
  const r = questionDtoSchema.safeParse(input);
  if (r.success) return { ok: true, value: r.data };
  return { ok: false, errors: r.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`) };
}

export function parseQuestionDto(input: unknown): QuestionDto {
  return questionDtoSchema.parse(input);
}

// ---------------------------------------------------------------------------
// 草稿 / patch schema（校对台表单校验）
// ---------------------------------------------------------------------------

export const questionDraftSchema = z.object({
  displayNo: z.string().trim().min(1, '题号不能为空'),
  kind: questionKindSchema,
  stem: z.string().trim().min(1, '题干不能为空'),
  options: z.array(questionOptionSchema),
  correctKeys: z.array(z.string()),
  explanation: z.string().nullable(),
});

export const questionPatchSchema = questionDraftSchema.partial();

export const parseJobOptionsSchema = z.object({
  provider: z.string().min(1),
  model: z.string().min(1),
  baseUrl: z.string().nullable(),
  temperature: z.number().min(0).max(2),
  timeoutSecs: z.number().int().min(5).max(600),
  thinking: z.enum(['disabled', 'enabled', 'auto']),
  overlapPages: z.union([z.literal(0), z.literal(1), z.literal(2)]),
  maxRetries: z.number().int().min(0).max(5),
  reparse: z.boolean(),
  allowVision: z.boolean(),
});

export const chapterRangeInputSchema = z
  .object({
    title: z.string().trim().min(1, '章节标题不能为空'),
    pageStart: z.number().int().min(1),
    pageEnd: z.number().int().min(1),
  })
  .superRefine((v, ctx) => {
    if (v.pageEnd < v.pageStart) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['pageEnd'], message: '章节结束页不能小于起始页' });
    }
  });

export const jobSnapshotSchema = z.object({
  id: z.string().min(1),
  chapterId: z.string().min(1),
  status: z.enum(['pending', 'running', 'succeeded', 'partial', 'failed', 'cancelled']),
  provider: z.string(),
  model: z.string(),
  currentBlock: z.number().int().min(0),
  totalBlocks: z.number().int().min(0),
  completedBlocks: z.number().int().min(0),
  failedBlocks: z.number().int().min(0),
  suspiciousCount: z.number().int().min(0),
  promptTokens: z.number().int().min(0),
  completionTokens: z.number().int().min(0),
  estimatedCostYuan: z.number().min(0),
  resumable: z.boolean(),
  errorCode: z.string().nullable(),
  errorMessage: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
  finishedAt: z.string().nullable(),
});

export const gradeResultSchema = z.object({
  questionId: z.string(),
  sessionId: z.string(),
  isCorrect: z.boolean(),
  selectedKeys: z.array(z.string()),
  correctKeys: z.array(z.string()),
  explanation: z.string().nullable(),
  wrongStatus: z.enum(['none', 'active', 'mastered', 'removed']),
  wrongCount: z.number().int().min(0),
  duplicate: z.boolean(),
  questionRevision: z.number().int().min(0),
});

// ---------------------------------------------------------------------------
// AI 输出 schema（与 Rust parse_service 的校验镜像；版本号变化须同步 cache key）
// ---------------------------------------------------------------------------

export const PROMPT_VERSION = 'p1';
export const AI_SCHEMA_VERSION = 's1';

const looseString = z
  .union([z.string(), z.number()])
  .transform((v) => String(v).trim())
  .pipe(z.string().min(1));

export const aiQuestionSchema = z.object({
  displayNo: looseString,
  kind: z.enum(['single_choice', 'multiple_choice', 'true_false', 'calculation', 'comprehensive', 'short_answer', 'unsupported']),
  stem: looseString,
  options: z
    .array(z.object({ key: looseString, text: z.union([z.string(), z.number()]).transform((v) => String(v)) }))
    .default([]),
  correctKeys: z
    .array(looseString)
    .default([]),
  explanation: z
    .union([z.string(), z.null()])
    .transform((v) => (v === null || v.trim() === '' ? null : v))
    .default(null),
  confidence: z.number().min(0).max(1).nullable().default(null),
  warnings: z.array(z.string()).default([]),
  sourceExcerpt: z.string().nullable().default(null),
  pageStart: z.number().int().min(1).nullable().default(null),
  pageEnd: z.number().int().min(1).nullable().default(null),
});
export type AiQuestion = z.infer<typeof aiQuestionSchema>;

export const aiBlockResponseSchema = z.object({
  questions: z.array(aiQuestionSchema),
});
export type AiBlockResponse = z.infer<typeof aiBlockResponseSchema>;

// ---------------------------------------------------------------------------
// 派生 warning 与判分规则（与 Rust domain 规则镜像）
// ---------------------------------------------------------------------------

const ANSWER_MARKER_RE = /【\s*答案\s*】|(?:^|\n)\s*(?:参考答案|答案)\s*[：:]/;
const EXPLANATION_MARKER_RE = /【\s*(?:答案)?解析\s*】|(?:^|\n)\s*(?:答案)?解析\s*[：:]|答案解析/;

export function normalizeKeys(keys: readonly string[]): string[] {
  const out: string[] = [];
  for (const raw of keys) {
    const k = raw.trim().toUpperCase();
    if (k && !out.includes(k)) out.push(k);
  }
  return out;
}

/** 由题目内容派生出的 warning（去重、保序） */
export function deriveQuestionWarnings(q: Pick<QuestionDto, 'kind' | 'stem' | 'options' | 'correctKeys' | 'confidence' | 'warnings'>): WarningCode[] {
  const out: WarningCode[] = [...q.warnings];
  const add = (w: WarningCode) => {
    if (!out.includes(w)) out.push(w);
  };
  if (q.kind === 'unsupported') add('unsupported_question_type');
  const optionKeys = q.options.map((o) => o.key.trim().toUpperCase());
  const correct = normalizeKeys(q.correctKeys);
  if (q.kind === 'single_choice' || q.kind === 'multiple_choice') {
    if (q.options.length === 0) {
      add('missing_option');
    } else if (q.kind === 'single_choice' && q.options.length !== 4) {
      add('missing_option');
    }
    if (new Set(optionKeys).size !== optionKeys.length) add('duplicate_option_key');
    if (correct.length === 0) {
      add('answer_missing');
    } else if (correct.some((k) => !optionKeys.includes(k))) {
      add('answer_not_in_options');
    }
  } else if (q.kind === 'true_false') {
    // 判断题：答案只能是 T（正确）/ F（错误）之一
    if (correct.length === 0) add('answer_missing');
    else if (correct.length !== 1 || !['T', 'F'].includes(correct[0])) add('answer_not_in_options');
  }
  if (ANSWER_MARKER_RE.test(q.stem)) add('possible_answer_in_stem');
  if (EXPLANATION_MARKER_RE.test(q.stem)) add('possible_explanation_in_stem');
  if (q.confidence !== null && q.confidence < 0.6) add('low_confidence');
  return out;
}

/**
 * 客观题判分：单选要求唯一正确选项；多选要求选项集合完全一致（少选/多选/错选均不得分）。
 * 返回 null 表示不可自动判分（主观题/不支持题型）。
 */
export function gradeChoice(kind: QuestionKind, correctKeys: readonly string[], selectedKeys: readonly string[]): boolean | null {
  if (kind !== 'single_choice' && kind !== 'multiple_choice' && kind !== 'true_false') return null;
  const correct = normalizeKeys(correctKeys);
  const selected = normalizeKeys(selectedKeys);
  if (correct.length === 0) return false; // 答案缺失时不可判对
  if (selected.length === 0) return false;
  if (correct.length !== selected.length) return false;
  return correct.every((k) => selected.includes(k));
}

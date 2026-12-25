/**
 * 前后端共享领域 DTO（Task 1 owner 维护）。
 * 约定：ID 为 UUID 字符串；时间为 UTC RFC 3339；PDF 页码从 1 开始。
 * Rust 侧 src-tauri/src/domain/* 使用 serde(rename_all = "camelCase") 与此一一对应。
 */

export type QuestionKind = 'single_choice' | 'multiple_choice' | 'true_false' | 'calculation' | 'comprehensive' | 'short_answer' | 'unsupported';
export type ReviewStatus = 'pending' | 'confirmed' | 'flagged';
export type SourceRole = 'question' | 'answer' | 'mixed';
export type DocumentType = 'text' | 'scanned' | 'mixed';
export type QuestionTag = 'important' | 'doubtful' | 'mastered';
export type WrongStatus = 'none' | 'active' | 'mastered' | 'removed';
export type WrongAction = 'mastered' | 'remove' | 'keep';

export const QUESTION_KINDS: readonly QuestionKind[] = [
  'single_choice',
  'multiple_choice',
  'true_false',
  'calculation',
  'comprehensive',
  'short_answer',
  'unsupported',
];
export const REVIEW_STATUSES: readonly ReviewStatus[] = ['pending', 'confirmed', 'flagged'];
export const SOURCE_ROLES: readonly SourceRole[] = ['question', 'answer', 'mixed'];
export const DOCUMENT_TYPES: readonly DocumentType[] = ['text', 'scanned', 'mixed'];
export const QUESTION_TAGS: readonly QuestionTag[] = ['important', 'doubtful', 'mastered'];

/** 字母选项的客观选择题（A–D，自动判分） */
export function isChoiceKind(kind: QuestionKind): boolean {
  return kind === 'single_choice' || kind === 'multiple_choice';
}
/** 判断题（正确 T / 错误 F，无字母选项，自动判分） */
export function isTrueFalseKind(kind: QuestionKind): boolean {
  return kind === 'true_false';
}
/** 可自动判分的客观题：单选 / 多选 / 判断 */
export function isObjectiveKind(kind: QuestionKind): boolean {
  return isChoiceKind(kind) || isTrueFalseKind(kind);
}
/** 主观题：计算分析题 / 综合题 / 简答题（查看参考答案后自评） */
export function isSubjectiveKind(kind: QuestionKind): boolean {
  return kind === 'calculation' || kind === 'comprehensive' || kind === 'short_answer';
}

export const WARNING_CODES = [
  'number_gap',
  'duplicate_number',
  'missing_option',
  'answer_missing',
  'answer_unmatched',
  'answer_not_in_options',
  'possible_answer_in_stem',
  'possible_explanation_in_stem',
  'cross_page_uncertain',
  'low_ocr_quality',
  'low_confidence',
  'unsupported_question_type',
  'source_excerpt_mismatch',
  // 解析/校验阶段扩展码（不属于疑题规则也会进入 warning 列表）
  'invalid_page_ref',
  'schema_invalid',
  'truncated_response',
  'provider_error',
  'duplicate_option_key',
  'answer_conflict',
] as const;
export type WarningCode = (typeof WARNING_CODES)[number];

export const WARNING_LABELS: Record<WarningCode, string> = {
  number_gap: '题号跳号',
  duplicate_number: '题号重复',
  missing_option: '选项不全',
  answer_missing: '缺少答案',
  answer_unmatched: '答案未配对',
  answer_not_in_options: '答案不在选项中',
  possible_answer_in_stem: '题干疑似含答案',
  possible_explanation_in_stem: '题干疑似含解析',
  cross_page_uncertain: '跨页不确定',
  low_ocr_quality: 'OCR 质量低',
  low_confidence: '模型置信度低',
  unsupported_question_type: '非客观选择题',
  source_excerpt_mismatch: '原文片段不匹配',
  invalid_page_ref: '页码引用无效',
  schema_invalid: 'JSON 结构不合法',
  truncated_response: '响应被截断',
  provider_error: '模型调用失败',
  duplicate_option_key: '选项字母重复',
  answer_conflict: '答案来源冲突',
};

export interface SourceRef {
  sourceId: string;
  role: SourceRole;
  pageStart: number;
  pageEnd: number;
  excerpt: string | null;
}

export interface QuestionOption {
  key: string;
  text: string;
  sortIndex: number;
}

export interface QuestionDto {
  id: string;
  chapterId: string;
  displayNo: string;
  kind: QuestionKind;
  stem: string;
  options: QuestionOption[];
  correctKeys: string[];
  explanation: string | null;
  reviewStatus: ReviewStatus;
  warnings: WarningCode[];
  confidence: number | null;
  sources: SourceRef[];
  revision: number;
  updatedAt: string;
}

export interface QuestionCandidateDto {
  id: string;
  questionId: string;
  jobId: string | null;
  blockId: string | null;
  displayNo: string;
  kind: QuestionKind;
  stem: string;
  options: QuestionOption[];
  correctKeys: string[];
  explanation: string | null;
  warnings: WarningCode[];
  confidence: number | null;
  sources: SourceRef[];
  status: string;
  createdAt: string;
}

export interface QuestionVersionDto {
  id: string;
  questionId: string;
  revision: number;
  origin: string;
  snapshot: QuestionDto;
  createdAt: string;
}

// ---------------------------------------------------------------------------
// 目录 / 资料
// ---------------------------------------------------------------------------

export interface DisciplineDto {
  id: string;
  name: string;
  sortIndex: number;
}
export interface PlatformDto {
  id: string;
  disciplineId: string;
  name: string;
  sortIndex: number;
}
export interface SubjectDto {
  id: string;
  platformId: string;
  name: string;
  sortIndex: number;
}
export interface MaterialDto {
  id: string;
  platformId: string;
  subjectId: string;
  name: string;
  sortIndex: number;
  createdAt: string;
  updatedAt: string;
}
export interface ChapterDto {
  id: string;
  materialId: string;
  title: string;
  pageStart: number;
  pageEnd: number;
  sortIndex: number;
}
export interface PageTextInfo {
  pageNumber: number;
  charCount: number;
  hasText: boolean;
  /** 该页是否使用了 OCR 文本（而非 PDF 原生文本层） */
  fromOcr: boolean;
  ocrQuality: number | null;
}
export interface TocCandidate {
  title: string;
  pageStart: number;
  confidence: number;
}
export interface PreflightReport {
  sourceId: string;
  pageCount: number;
  encrypted: boolean;
  documentType: DocumentType;
  totalChars: number;
  textPages: number;
  emptyPages: number;
  pages: PageTextInfo[];
  tocCandidates: TocCandidate[];
  warnings: WarningCode[];
  warningMessages: string[];
}
export interface SourceDocumentDto {
  id: string;
  materialId: string;
  role: SourceRole;
  fileName: string;
  sha256: string;
  byteSize: number;
  pageCount: number;
  documentType: DocumentType;
  encrypted: boolean;
  createdAt: string;
  preflight: PreflightReport | null;
}
export interface ChapterNode extends ChapterDto {
  questionCount: number;
  confirmedCount: number;
  pendingCount: number;
  flaggedCount: number;
  jobCount: number;
}
export interface MaterialNode extends MaterialDto {
  sources: SourceDocumentDto[];
  chapters: ChapterNode[];
}
export interface SubjectNode extends SubjectDto {
  materials: MaterialNode[];
}
export interface PlatformNode extends PlatformDto {
  subjects: SubjectNode[];
}
export interface DisciplineNode extends DisciplineDto {
  platforms: PlatformNode[];
}
export interface CatalogueTree {
  disciplines: DisciplineNode[];
}

// ---------------------------------------------------------------------------
// 导入 / 预检 / 切章
// ---------------------------------------------------------------------------

export interface ChapterRangeInput {
  title: string;
  pageStart: number;
  pageEnd: number;
}

// ---------------------------------------------------------------------------
// 解析
// ---------------------------------------------------------------------------

export type ThinkingMode = 'disabled' | 'enabled' | 'auto';
export type JobStatus = 'pending' | 'running' | 'succeeded' | 'partial' | 'failed' | 'cancelled';
export type BlockStatus = 'pending' | 'running' | 'succeeded' | 'failed' | 'cancelled';

export interface ParseJobOptions {
  provider: string;
  model: string;
  baseUrl: string | null;
  temperature: number;
  timeoutSecs: number;
  thinking: ThinkingMode;
  overlapPages: number;
  maxRetries: number;
  /** true 时结果作为候选新版本，不覆盖已确认题 */
  reparse: boolean;
  /** 扫描页无文本时是否允许把页面图发给视觉模型（仍需用户在确认框勾选） */
  allowVision: boolean;
}

export interface ParsePlanBlock {
  blockIndex: number;
  pageStart: number;
  pageEnd: number;
  charCount: number;
  fingerprint: string;
  cached: boolean;
  needsOcr: boolean;
  missingTextPages: number[];
  allowVision: boolean;
}
export interface ParsePlan {
  chapterId: string;
  chapterTitle: string;
  provider: string;
  model: string;
  blocks: ParsePlanBlock[];
  totalChars: number;
  cachedBlocks: number;
  estimatedPromptTokens: number;
  estimatedCostYuan: number;
  priceNote: string;
}

export interface JobSnapshot {
  id: string;
  chapterId: string;
  status: JobStatus;
  provider: string;
  model: string;
  currentBlock: number;
  totalBlocks: number;
  completedBlocks: number;
  failedBlocks: number;
  suspiciousCount: number;
  promptTokens: number;
  completionTokens: number;
  estimatedCostYuan: number;
  resumable: boolean;
  errorCode: string | null;
  errorMessage: string | null;
  createdAt: string;
  updatedAt: string;
  finishedAt: string | null;
}

export interface ParseBlockDto {
  id: string;
  jobId: string;
  blockIndex: number;
  pageStart: number;
  pageEnd: number;
  status: BlockStatus;
  attemptCount: number;
  cacheHit: boolean;
  questionCount: number;
  suspiciousCount: number;
  promptTokens: number;
  completionTokens: number;
  errorCode: string | null;
  errorMessage: string | null;
  rawResponse: string | null;
  updatedAt: string;
}

// ---------------------------------------------------------------------------
// 校对 / 配对
// ---------------------------------------------------------------------------

export type ReviewFilter = 'all' | 'warnings' | 'pending' | 'confirmed' | 'flagged';
export type ReviewFilterValue = ReviewFilter | { warningCode: WarningCode };

export interface QuestionPatch {
  displayNo?: string;
  kind?: QuestionKind;
  stem?: string;
  options?: QuestionOption[];
  correctKeys?: string[];
  explanation?: string | null;
  warnings?: WarningCode[];
}

export interface MergePatch extends QuestionPatch {
  chapterId?: string;
  sources?: SourceRef[];
}

export interface PairingReport {
  chapterId: string;
  matched: number;
  unmatched: number;
  ambiguous: number;
  details: PairingDetail[];
}
export interface PairingDetail {
  displayNo: string;
  status: 'matched' | 'unmatched' | 'ambiguous' | 'conflict';
  questionId: string | null;
  sourceId: string | null;
  pageStart: number | null;
  pageEnd: number | null;
  message: string | null;
}

// ---------------------------------------------------------------------------
// 练习 / 错题 / 标记 / 统计
// ---------------------------------------------------------------------------

export type PracticeMode = 'practice' | 'random' | 'wrong_only' | 'tag_only';
export type SessionStatus = 'active' | 'completed' | 'abandoned';

export interface PracticeFilter {
  chapterId?: string | null;
  materialId?: string | null;
  platformId?: string | null;
  subjectId?: string | null;
  tag?: QuestionTag | null;
  wrongOnly?: boolean;
  keyword?: string | null;
  displayNo?: string | null;
  /** 默认 false：只练已确认题 */
  includePending?: boolean;
}

export interface SessionDto {
  id: string;
  mode: PracticeMode;
  filter: PracticeFilter;
  status: SessionStatus;
  currentIndex: number;
  totalQuestions: number;
  answeredCount: number;
  correctCount: number;
  createdAt: string;
  updatedAt: string;
  finishedAt: string | null;
}

export interface GradeResult {
  questionId: string;
  sessionId: string;
  isCorrect: boolean;
  selectedKeys: string[];
  correctKeys: string[];
  explanation: string | null;
  /** 主观题手写答案（仅本机保存）；选择题为 null */
  userAnswer: string | null;
  wrongStatus: WrongStatus;
  wrongCount: number;
  /** 重复提交同一题时为 true，不重复计分/计错 */
  duplicate: boolean;
  questionRevision: number;
}

export interface SessionAttemptDto {
  questionId: string;
  displayNo: string;
  kind: QuestionKind;
  selectedKeys: string[];
  userAnswer: string | null;
  isCorrect: boolean;
  questionRevision: number;
  answeredAt: string;
}

/** 答题卡条目：会话内每题的作答状态（用于回看已答题目） */
export interface SheetItemDto {
  index: number;
  questionId: string;
  displayNo: string;
  kind: QuestionKind;
  answered: boolean;
  isCorrect: boolean | null;
  selectedKeys: string[];
  userAnswer: string | null;
  questionRevision: number | null;
  answeredAt: string | null;
}

/** 题库页按章节上传题目/答案 PDF 的收件箱记录 */
export interface InboxUploadDto {
  id: string;
  chapterId: string;
  chapterTitle: string;
  platformName: string;
  subjectName: string;
  questionFileName: string;
  questionStoredPath: string;
  questionByteSize: number;
  answerFileName: string | null;
  answerStoredPath: string | null;
  answerByteSize: number | null;
  note: string | null;
  status: 'pending' | 'done';
  createdAt: string;
  processedAt: string | null;
}

export interface SearchQuery {
  keyword?: string | null;
  displayNo?: string | null;
  chapterId?: string | null;
  materialId?: string | null;
  platformId?: string | null;
  subjectId?: string | null;
  tag?: QuestionTag | null;
  wrongOnly?: boolean;
  includePending?: boolean;
  limit?: number | null;
}

export interface WrongItemDto {
  questionId: string;
  wrongCount: number;
  firstWrongAt: string;
  lastWrongAt: string;
  status: WrongStatus;
  reasonTags: string[];
  chapterId: string;
  displayNo: string;
  stemPreview: string;
}

export interface StatsDto {
  totalQuestions: number;
  confirmedQuestions: number;
  totalAttempts: number;
  uniqueAnswered: number;
  correctRate: number | null;
  wrongActive: number;
  chapters: ChapterStatDto[];
  topWrongChapters: ChapterStatDto[];
}
export interface ChapterStatDto {
  chapterId: string;
  chapterTitle: string;
  materialName: string;
  /** 四级目录定位：学科 → 平台 → 科目 → 章节 */
  disciplineId: string;
  disciplineName: string;
  platformId: string;
  platformName: string;
  subjectName: string;
  questionCount: number;
  confirmedCount: number;
  answeredCount: number;
  correctCount: number;
  correctRate: number | null;
  wrongCount: number;
}

// ---------------------------------------------------------------------------
// OCR
// ---------------------------------------------------------------------------

export type OcrJobStatus = 'pending' | 'running' | 'succeeded' | 'partial' | 'failed' | 'cancelled';

export interface OcrBlock {
  text: string;
  confidence: number;
  box: [number, number, number, number] | null;
}
export interface OcrPageResult {
  pageNumber: number;
  text: string;
  blocks: OcrBlock[];
  avgConfidence: number;
  charCount: number;
  garbledRatio: number;
  quality: 'good' | 'fair' | 'poor';
  qualityReasons: string[];
  fromCache: boolean;
  updatedAt: string;
}
export interface OcrJobSnapshot {
  id: string;
  sourceId: string;
  status: OcrJobStatus;
  pageNumbers: number[];
  totalPages: number;
  completedPages: number;
  failedPages: number;
  currentPage: number | null;
  errorCode: string | null;
  errorMessage: string | null;
  createdAt: string;
  updatedAt: string;
  finishedAt: string | null;
}

// ---------------------------------------------------------------------------
// 设置 / 凭据 / 备份
// ---------------------------------------------------------------------------

export interface ProviderConfig {
  provider: string;
  label: string;
  baseUrl: string;
  model: string;
  apiKeyConfigured: boolean;
  visionCapable: boolean;
}

export interface AppSettings {
  defaultProvider: string;
  providers: ProviderConfig[];
  temperature: number;
  timeoutSecs: number;
  thinking: ThinkingMode;
  overlapPages: number;
  maxRetries: number;
  defaultMode: PracticeMode;
  defaultPracticeCount: number;
  /** 配色方案 id（vscode_light / solarized_light / vscode_dark / one_dark_pro / monokai / tokyo_night） */
  uiTheme: string;
  ocrConfidenceThreshold: number;
  ocrMaxConcurrent: number;
  ocrDpi: number;
  backupDir: string | null;
  autoBackupOnStart: boolean;
  dataRoot: string;
  // 估算单价（元 / 百万 token），仅用于估算展示，不代表账单
  pricePerMillionPromptYuan: number;
  pricePerMillionCompletionYuan: number;
  visionEnabled: boolean;
  ocrWorkerPath: string | null;
  appVersion: string;
}

export interface SettingsPatch {
  defaultProvider?: string;
  providerBaseUrl?: { provider: string; value: string };
  providerModel?: { provider: string; value: string };
  temperature?: number;
  timeoutSecs?: number;
  thinking?: ThinkingMode;
  overlapPages?: number;
  maxRetries?: number;
  defaultMode?: PracticeMode;
  defaultPracticeCount?: number;
  uiTheme?: string;
  ocrConfidenceThreshold?: number;
  ocrMaxConcurrent?: number;
  ocrDpi?: number;
  backupDir?: string | null;
  autoBackupOnStart?: boolean;
  pricePerMillionPromptYuan?: number;
  pricePerMillionCompletionYuan?: number;
  visionEnabled?: boolean;
  ocrWorkerPath?: string | null;
}

export interface BackupInfo {
  fileName: string;
  path: string;
  byteSize: number;
  createdAt: string;
  sha256: string;
  kind: 'auto' | 'manual' | 'migration';
  schemaVersion: number;
}
export interface BackupManifest {
  formatVersion: number;
  schemaVersion: number;
  createdAt: string;
  appVersion: string;
  kind: string;
  includes: string[];
  fileCount: number;
  totalBytes: number;
  checksums: Record<string, string>;
}
export interface RestorePreview {
  packagePath: string;
  manifest: BackupManifest;
  valid: boolean;
  problems: string[];
  questionCount: number;
  chapterCount: number;
  sourceCount: number;
  attemptCount: number;
  targetDataRoot: string;
}
export interface RestoreResult {
  restoredTo: string;
  safetySnapshotPath: string | null;
  requiresRestart: boolean;
  message: string;
}

// ---------------------------------------------------------------------------
// 其他 DTO（IPC 辅助返回）
// ---------------------------------------------------------------------------

export interface PageText {
  pageNumber: number;
  text: string;
  fromOcr: boolean;
}

export interface QuestionMeta {
  questionId: string;
  tags: QuestionTag[];
  wrongStatus: WrongStatus;
  wrongCount: number;
  lastWrongAt: string | null;
  reasonTags: string[];
}

export interface AppInfo {
  dataRoot: string;
  dbPath: string;
  sourcesDir: string;
  backupDir: string;
  appVersion: string;
  platform: string;
  ocrWorkerAvailable: boolean;
}

export interface ProviderTestResult {
  ok: boolean;
  message: string;
  latencyMs: number;
}

// ---------------------------------------------------------------------------
// 统一错误
// ---------------------------------------------------------------------------

export interface AppErrorDto {
  code: string;
  userMessage: string;
  retryable: boolean;
}

export function isAppErrorDto(value: unknown): value is AppErrorDto {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  return typeof v.code === 'string' && typeof v.userMessage === 'string' && typeof v.retryable === 'boolean';
}

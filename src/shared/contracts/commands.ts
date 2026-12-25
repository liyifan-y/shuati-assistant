/**
 * Tauri IPC command 契约：命令名 -> 参数 / 返回值。
 * Rust 侧 src-tauri/src/commands/* 与 src-tauri/src/lib.rs 的 invoke_handler 必须与本表一致。
 */
import type {
  AppInfo,
  AppSettings,
  BackupInfo,
  CatalogueTree,
  ChapterDto,
  ChapterRangeInput,
  DisciplineDto,
  GradeResult,
  InboxUploadDto,
  JobSnapshot,
  MaterialDto,
  MergePatch,
  OcrJobSnapshot,
  OcrPageResult,
  PairingReport,
  ParseBlockDto,
  ParseJobOptions,
  ParsePlan,
  PageText,
  PlatformDto,
  PracticeFilter,
  PracticeMode,
  PreflightReport,
  ProviderTestResult,
  QuestionCandidateDto,
  QuestionDto,
  QuestionMeta,
  QuestionKind,
  QuestionPatch,
  QuestionTag,
  QuestionVersionDto,
  RestorePreview,
  RestoreResult,
  ReviewFilterValue,
  SearchQuery,
  SessionAttemptDto,
  SessionDto,
  SettingsPatch,
  SheetItemDto,
  SourceDocumentDto,
  SourceRef,
  SourceRole,
  StatsDto,
  SubjectDto,
  WrongAction,
  WrongItemDto,
} from './domain';

/** 每个命令的参数（JS 侧 camelCase；Rust #[tauri::command] 用 snake_case 参数名，由 Tauri 自动映射）与返回值 */
export interface CommandMap {
  // ---- 目录 ----
  get_catalogue_tree: { args: Record<string, never>; result: CatalogueTree };
  create_discipline: { args: { name: string }; result: DisciplineDto };
  rename_discipline: { args: { id: string; name: string }; result: DisciplineDto };
  delete_discipline: { args: { id: string }; result: null };
  reorder_disciplines: { args: { ids: string[] }; result: null };
  create_platform: { args: { disciplineId: string; name: string }; result: PlatformDto };
  rename_platform: { args: { id: string; name: string }; result: PlatformDto };
  delete_platform: { args: { id: string }; result: null };
  reorder_platforms: { args: { ids: string[] }; result: null };
  create_subject: { args: { platformId: string; name: string }; result: SubjectDto };
  rename_subject: { args: { id: string; name: string }; result: SubjectDto };
  delete_subject: { args: { id: string }; result: null };
  reorder_subjects: { args: { ids: string[] }; result: null };
  create_material: { args: { platformId: string; subjectId: string; name: string }; result: MaterialDto };
  rename_material: { args: { id: string; name: string }; result: MaterialDto };
  move_material: { args: { id: string; platformId: string; subjectId: string }; result: MaterialDto };
  delete_material: { args: { id: string }; result: null };
  rename_chapter: { args: { id: string; title: string }; result: ChapterDto };
  create_chapter_entry: { args: { platformId: string; subjectId: string; title: string }; result: ChapterDto };
  delete_chapter: { args: { id: string }; result: null };

  // ---- 导入 / 预检 / 切章 ----
  import_source: { args: { path: string; materialId: string; role: SourceRole }; result: SourceDocumentDto };
  preflight_source: { args: { sourceId: string }; result: PreflightReport };
  save_chapter_ranges: { args: { sourceId: string; ranges: ChapterRangeInput[] }; result: ChapterDto[] };
  delete_source: { args: { sourceId: string }; result: null };
  list_sources: { args: { materialId: string }; result: SourceDocumentDto[] };

  // ---- 上传收件箱（题库页按章节上传题目/答案 PDF，助手解析入库） ----
  submit_inbox_upload: {
    args: { chapterId: string; questionPath: string; answerPath?: string | null; note?: string | null };
    result: InboxUploadDto;
  };
  list_inbox_uploads: { args: { chapterId?: string | null }; result: InboxUploadDto[] };
  delete_inbox_upload: { args: { id: string }; result: null };

  // ---- PDF 访问 ----
  read_source_base64: { args: { sourceId: string }; result: string };
  get_page_texts: { args: { sourceId: string; pageStart: number; pageEnd: number }; result: PageText[] };

  // ---- 解析 ----
  get_parse_defaults: { args: Record<string, never>; result: ParseJobOptions };
  plan_parse: { args: { chapterId: string; options: ParseJobOptions }; result: ParsePlan };
  start_parse: { args: { chapterId: string; options: ParseJobOptions }; result: JobSnapshot };
  get_parse_job: { args: { jobId: string }; result: JobSnapshot };
  list_parse_jobs: { args: { chapterId: string }; result: JobSnapshot[] };
  cancel_parse_job: { args: { jobId: string }; result: JobSnapshot };
  retry_parse_block: { args: { blockId: string }; result: JobSnapshot };
  list_parse_blocks: { args: { jobId: string }; result: ParseBlockDto[] };

  // ---- 校对 ----
  list_review_questions: { args: { chapterId: string; filter: ReviewFilterValue | null }; result: QuestionDto[] };
  get_question: { args: { questionId: string }; result: QuestionDto };
  update_question_answer: { args: { questionId: string; correctKeys: string[]; explanation: string | null }; result: QuestionDto };
  save_question_draft: { args: { questionId: string; patch: QuestionPatch }; result: QuestionDto };
  confirm_question: { args: { questionId: string }; result: QuestionDto };
  flag_question: { args: { questionId: string }; result: QuestionDto };
  confirm_chapter: { args: { chapterId: string; onlyWarningFree: boolean }; result: number };
  merge_questions: { args: { sourceIds: string[]; targetPatch: MergePatch }; result: QuestionDto };
  delete_question: { args: { questionId: string }; result: null };
  get_question_sources: { args: { questionId: string }; result: SourceRef[] };
  pair_answers: { args: { chapterId: string }; result: PairingReport };
  manual_pair_answer: {
    args: {
      questionId: string;
      sourceId: string;
      pageStart: number;
      pageEnd: number;
      excerpt?: string | null;
      correctKeys?: string[] | null;
      explanation?: string | null;
    };
    result: QuestionDto;
  };
  list_question_versions: { args: { questionId: string }; result: QuestionVersionDto[] };
  list_question_candidates: { args: { questionId: string }; result: QuestionCandidateDto[] };
  adopt_question_version: { args: { questionId: string; versionId: string }; result: QuestionDto };

  // ---- 练习 ----
  start_practice: { args: { filter: PracticeFilter; mode: PracticeMode; targetCount: number | null }; result: SessionDto };
  get_next_question: { args: { sessionId: string }; result: QuestionDto | null };
  submit_answer: {
    args: { sessionId: string; questionId: string; selectedKeys: string[]; selfCorrect?: boolean | null; userAnswer?: string | null };
    result: GradeResult;
  };
  get_session_sheet: { args: { sessionId: string }; result: SheetItemDto[] };
  resume_practice: { args: { sessionId: string }; result: SessionDto };
  abandon_practice: { args: { sessionId: string }; result: SessionDto };
  set_question_tag: { args: { questionId: string; tag: QuestionTag; enabled: boolean }; result: null };
  resolve_wrong_item: { args: { questionId: string; action: WrongAction }; result: null };
  list_sessions: { args: { limit: number | null }; result: SessionDto[] };
  delete_practice_session: { args: { sessionId: string }; result: null };
  list_session_attempts: { args: { sessionId: string }; result: SessionAttemptDto[] };
  search_questions: { args: { query: SearchQuery }; result: QuestionDto[] };
  get_question_meta: { args: { questionId: string }; result: QuestionMeta };
  get_stats: { args: Record<string, never>; result: StatsDto };
  list_wrong_items: { args: Record<string, never>; result: WrongItemDto[] };
  set_wrong_reason: { args: { questionId: string; reasons: string[] }; result: null };

  // ---- OCR ----
  run_ocr: { args: { sourceId: string; pageNumbers: number[] | null; dpi: number | null }; result: OcrJobSnapshot };
  get_ocr_job: { args: { jobId: string }; result: OcrJobSnapshot };
  get_latest_ocr_job: { args: { sourceId: string }; result: OcrJobSnapshot | null };
  cancel_ocr_job: { args: { jobId: string }; result: OcrJobSnapshot };
  list_ocr_pages: { args: { sourceId: string }; result: OcrPageResult[] };

  // ---- 设置 / 凭据 / 备份 ----
  get_settings: { args: Record<string, never>; result: AppSettings };
  update_settings: { args: { patch: SettingsPatch }; result: AppSettings };
  change_data_root: { args: { newRoot: string; moveExisting: boolean }; result: AppSettings };
  set_api_key: { args: { provider: string; apiKey: string }; result: null };
  clear_api_key: { args: { provider: string }; result: null };
  test_provider_connection: { args: { provider: string }; result: ProviderTestResult };
  get_app_info: { args: Record<string, never>; result: AppInfo };
  create_backup: { args: { kind: string }; result: BackupInfo };
  list_backups: { args: Record<string, never>; result: BackupInfo[] };
  export_migration_package: { args: { destPath: string }; result: BackupInfo };
  preview_restore: { args: { packagePath: string }; result: RestorePreview };
  restore_backup: { args: { packagePath: string }; result: RestoreResult };
}

export type CommandName = keyof CommandMap;
export type CommandArgs<K extends CommandName> = CommandMap[K]['args'];
export type CommandResult<K extends CommandName> = CommandMap[K]['result'];

export const COMMAND_NAMES: readonly CommandName[] = [
  'get_catalogue_tree',
  'create_discipline',
  'rename_discipline',
  'delete_discipline',
  'reorder_disciplines',
  'create_platform',
  'rename_platform',
  'delete_platform',
  'reorder_platforms',
  'create_subject',
  'rename_subject',
  'delete_subject',
  'reorder_subjects',
  'create_material',
  'rename_material',
  'move_material',
  'delete_material',
  'rename_chapter',
  'create_chapter_entry',
  'delete_chapter',
  'import_source',
  'preflight_source',
  'save_chapter_ranges',
  'delete_source',
  'list_sources',
  'submit_inbox_upload',
  'list_inbox_uploads',
  'delete_inbox_upload',
  'read_source_base64',
  'get_page_texts',
  'get_parse_defaults',
  'plan_parse',
  'start_parse',
  'get_parse_job',
  'list_parse_jobs',
  'cancel_parse_job',
  'retry_parse_block',
  'list_parse_blocks',
  'list_review_questions',
  'get_question',
  'update_question_answer',
  'save_question_draft',
  'confirm_question',
  'flag_question',
  'confirm_chapter',
  'merge_questions',
  'delete_question',
  'get_question_sources',
  'pair_answers',
  'manual_pair_answer',
  'list_question_versions',
  'list_question_candidates',
  'adopt_question_version',
  'start_practice',
  'get_next_question',
  'submit_answer',
  'get_session_sheet',
  'resume_practice',
  'abandon_practice',
  'set_question_tag',
  'resolve_wrong_item',
  'list_sessions',
  'delete_practice_session',
  'list_session_attempts',
  'search_questions',
  'get_question_meta',
  'get_stats',
  'list_wrong_items',
  'set_wrong_reason',
  'run_ocr',
  'get_ocr_job',
  'get_latest_ocr_job',
  'cancel_ocr_job',
  'list_ocr_pages',
  'get_settings',
  'update_settings',
  'change_data_root',
  'set_api_key',
  'clear_api_key',
  'test_provider_connection',
  'get_app_info',
  'create_backup',
  'list_backups',
  'export_migration_package',
  'preview_restore',
  'restore_backup',
];

export const ALL_QUESTION_KINDS: readonly QuestionKind[] = [
  'single_choice',
  'multiple_choice',
  'true_false',
  'calculation',
  'comprehensive',
  'short_answer',
  'unsupported',
];

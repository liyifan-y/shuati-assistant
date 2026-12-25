import { describe, expect, it } from 'vitest';
import {
  aiBlockResponseSchema,
  deriveQuestionWarnings,
  gradeChoice,
  jobSnapshotSchema,
  normalizeKeys,
  safeParseQuestionDto,
} from '../src/shared/contracts/schemas';
import type { QuestionDto } from '../src/shared/contracts/domain';

function baseQuestion(overrides: Partial<QuestionDto> = {}): QuestionDto {
  return {
    id: 'q1',
    chapterId: 'c1',
    displayNo: '1',
    kind: 'single_choice',
    stem: '下列各项中，属于会计基本假设的是（  ）。',
    options: [
      { key: 'A', text: '权责发生制', sortIndex: 0 },
      { key: 'B', text: '会计主体', sortIndex: 1 },
      { key: 'C', text: '历史成本', sortIndex: 2 },
      { key: 'D', text: '谨慎性', sortIndex: 3 },
    ],
    correctKeys: ['B'],
    explanation: '会计基本假设包括会计主体、持续经营、会计分期和货币计量。',
    reviewStatus: 'pending',
    warnings: [],
    confidence: 0.95,
    sources: [{ sourceId: 's1', role: 'question', pageStart: 2, pageEnd: 2, excerpt: '1. 下列各项中…' }],
    revision: 0,
    updatedAt: '2026-12-25T00:00:00Z',
    ...overrides,
  };
}

describe('questionDtoSchema', () => {
  it('接受合法单选题', () => {
    const r = safeParseQuestionDto(baseQuestion());
    expect(r.ok).toBe(true);
  });

  it('接受合法多选题', () => {
    const r = safeParseQuestionDto(
      baseQuestion({
        displayNo: '4',
        kind: 'multiple_choice',
        correctKeys: ['A', 'B', 'D'],
        options: [
          { key: 'A', text: '资产', sortIndex: 0 },
          { key: 'B', text: '负债', sortIndex: 1 },
          { key: 'C', text: '所有者权益', sortIndex: 2 },
          { key: 'D', text: '利润', sortIndex: 3 },
        ],
      }),
    );
    expect(r.ok).toBe(true);
  });

  it('拒绝无来源页的题目', () => {
    const r = safeParseQuestionDto(baseQuestion({ sources: [] }));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.join(' ')).toContain('来源页');
  });

  it('拒绝页码为 0 或负数', () => {
    expect(safeParseQuestionDto(baseQuestion({ sources: [{ sourceId: 's1', role: 'question', pageStart: 0, pageEnd: 1, excerpt: null }] })).ok).toBe(false);
    expect(safeParseQuestionDto(baseQuestion({ sources: [{ sourceId: 's1', role: 'question', pageStart: 2, pageEnd: 1, excerpt: null }] })).ok).toBe(false);
  });

  it('拒绝空选项文本与空选项 key', () => {
    const emptyText = baseQuestion({
      options: [
        { key: 'A', text: '   ', sortIndex: 0 },
        { key: 'B', text: '会计主体', sortIndex: 1 },
        { key: 'C', text: '历史成本', sortIndex: 2 },
        { key: 'D', text: '谨慎性', sortIndex: 3 },
      ],
    });
    expect(safeParseQuestionDto(emptyText).ok).toBe(false);
    const emptyKey = baseQuestion({
      options: [
        { key: '', text: '权责发生制', sortIndex: 0 },
        { key: 'B', text: '会计主体', sortIndex: 1 },
      ],
    });
    expect(safeParseQuestionDto(emptyKey).ok).toBe(false);
  });

  it('拒绝重复选项 key 与单选题多个答案', () => {
    expect(
      safeParseQuestionDto(
        baseQuestion({
          options: [
            { key: 'A', text: '甲', sortIndex: 0 },
            { key: 'a', text: '乙', sortIndex: 1 },
            { key: 'C', text: '丙', sortIndex: 2 },
            { key: 'D', text: '丁', sortIndex: 3 },
          ],
        }),
      ).ok,
    ).toBe(false);
    expect(safeParseQuestionDto(baseQuestion({ correctKeys: ['A', 'B'] })).ok).toBe(false);
  });

  it('接受计算分析题/综合题（无选项、无选项答案）', () => {
    for (const kind of ['calculation', 'comprehensive'] as const) {
      const r = safeParseQuestionDto(baseQuestion({ kind, options: [], correctKeys: [], explanation: '参考答案……' }));
      expect(r.ok).toBe(true);
    }
  });

  it('接受判断题（无选项、T/F 答案）与简答题（无选项、参考答案在解析里）', () => {
    for (const keys of [['T'], ['F']]) {
      const r = safeParseQuestionDto(baseQuestion({ kind: 'true_false', options: [], correctKeys: keys, explanation: '解析……' }));
      expect(r.ok).toBe(true);
    }
    const sa = safeParseQuestionDto(baseQuestion({ kind: 'short_answer', options: [], correctKeys: [], explanation: '参考答案……' }));
    expect(sa.ok).toBe(true);
    // 判断题只能有一个答案
    expect(safeParseQuestionDto(baseQuestion({ kind: 'true_false', options: [], correctKeys: ['T', 'F'] })).ok).toBe(false);
  });

  it('选项为空数组时 schema 通过，但由规则产生 missing_option warning（不静默丢弃）', () => {
    const q = baseQuestion({ options: [], correctKeys: [] });
    expect(safeParseQuestionDto(q).ok).toBe(true);
    expect(deriveQuestionWarnings(q)).toContain('missing_option');
  });
});

describe('deriveQuestionWarnings', () => {
  it('答案不在选项中 → answer_not_in_options', () => {
    const q = baseQuestion({ correctKeys: ['E'] });
    expect(safeParseQuestionDto(q).ok).toBe(true);
    expect(deriveQuestionWarnings(q)).toContain('answer_not_in_options');
  });

  it('客观题缺答案 → answer_missing', () => {
    expect(deriveQuestionWarnings(baseQuestion({ correctKeys: [] }))).toContain('answer_missing');
  });

  it('单选选项不是 4 个 → missing_option', () => {
    const q = baseQuestion({
      options: [
        { key: 'A', text: '甲', sortIndex: 0 },
        { key: 'B', text: '乙', sortIndex: 1 },
        { key: 'C', text: '丙', sortIndex: 2 },
      ],
      correctKeys: ['B'],
    });
    expect(deriveQuestionWarnings(q)).toContain('missing_option');
  });

  it('题干疑似含答案或解析 → possible_answer_in_stem / possible_explanation_in_stem', () => {
    const q = baseQuestion({ stem: '1. 下列说法正确的是（  ）。\n答案：B\n解析：会计主体是基本假设。' });
    const w = deriveQuestionWarnings(q);
    expect(w).toContain('possible_answer_in_stem');
    expect(w).toContain('possible_explanation_in_stem');
  });

  it('主观题 → unsupported_question_type，不伪装成选择题', () => {
    const q = baseQuestion({ kind: 'unsupported', options: [], correctKeys: [] });
    expect(deriveQuestionWarnings(q)).toContain('unsupported_question_type');
    expect(deriveQuestionWarnings(q)).not.toContain('missing_option');
  });

  it('计算分析题/综合题不产生 missing_option / answer_missing（答案在 explanation 中）', () => {
    for (const kind of ['calculation', 'comprehensive'] as const) {
      const q = baseQuestion({ kind, options: [], correctKeys: [], explanation: '参考答案……' });
      const w = deriveQuestionWarnings(q);
      expect(w).not.toContain('missing_option');
      expect(w).not.toContain('answer_missing');
      expect(w).not.toContain('unsupported_question_type');
    }
  });

  it('简答题按主观题处理：不需要选项与选项答案，也不标 unsupported', () => {
    const q = baseQuestion({ kind: 'short_answer', options: [], correctKeys: [], explanation: '参考答案……' });
    const w = deriveQuestionWarnings(q);
    expect(w).not.toContain('missing_option');
    expect(w).not.toContain('answer_missing');
    expect(w).not.toContain('unsupported_question_type');
  });

  it('判断题：T/F 合法；缺答案或答案不是 T/F 给 warning', () => {
    expect(deriveQuestionWarnings(baseQuestion({ kind: 'true_false', options: [], correctKeys: ['T'] }))).toEqual([]);
    expect(deriveQuestionWarnings(baseQuestion({ kind: 'true_false', options: [], correctKeys: ['F'] }))).toEqual([]);
    expect(deriveQuestionWarnings(baseQuestion({ kind: 'true_false', options: [], correctKeys: [] }))).toContain('answer_missing');
    expect(deriveQuestionWarnings(baseQuestion({ kind: 'true_false', options: [], correctKeys: ['A'] }))).toContain('answer_not_in_options');
  });

  it('低置信度 → low_confidence', () => {
    expect(deriveQuestionWarnings(baseQuestion({ confidence: 0.4 }))).toContain('low_confidence');
  });

  it('去重且不重复已有 warning', () => {
    const q = baseQuestion({ correctKeys: [], warnings: ['answer_missing'] });
    const w = deriveQuestionWarnings(q);
    expect(w.filter((x) => x === 'answer_missing')).toHaveLength(1);
  });
});

describe('gradeChoice（CPA 多选全对口径）', () => {
  it('单选：唯一正确选项判对，其余判错', () => {
    expect(gradeChoice('single_choice', ['B'], ['B'])).toBe(true);
    expect(gradeChoice('single_choice', ['B'], ['b'])).toBe(true);
    expect(gradeChoice('single_choice', ['B'], ['A'])).toBe(false);
    expect(gradeChoice('single_choice', ['B'], ['A', 'B'])).toBe(false);
    expect(gradeChoice('single_choice', ['B'], [])).toBe(false);
  });

  it('多选：只有选项集合完全一致才得分', () => {
    const correct = ['A', 'B', 'D'];
    expect(gradeChoice('multiple_choice', correct, ['D', 'A', 'B'])).toBe(true); // 顺序无关
    expect(gradeChoice('multiple_choice', correct, ['A', 'B'])).toBe(false); // 少选
    expect(gradeChoice('multiple_choice', correct, ['A', 'B', 'C', 'D'])).toBe(false); // 多选
    expect(gradeChoice('multiple_choice', correct, ['A', 'B', 'C'])).toBe(false); // 错选
    expect(gradeChoice('multiple_choice', correct, [])).toBe(false);
  });

  it('重复选择同一 key 视为同一答案', () => {
    expect(gradeChoice('multiple_choice', ['A', 'B'], ['A', 'A', 'B'])).toBe(true);
  });

  it('答案缺失时不可判对', () => {
    expect(gradeChoice('single_choice', [], ['A'])).toBe(false);
    expect(gradeChoice('multiple_choice', [], ['A', 'B'])).toBe(false);
  });

  it('判断题：正确(T) / 错误(F) 唯一答案判分', () => {
    expect(gradeChoice('true_false', ['T'], ['T'])).toBe(true);
    expect(gradeChoice('true_false', ['F'], ['f'])).toBe(true);
    expect(gradeChoice('true_false', ['T'], ['F'])).toBe(false);
    expect(gradeChoice('true_false', ['T'], [])).toBe(false);
    expect(gradeChoice('true_false', ['T'], ['T', 'F'])).toBe(false);
    expect(gradeChoice('true_false', [], ['T'])).toBe(false);
  });

  it('主观题不自动判分', () => {
    expect(gradeChoice('unsupported', [], ['A'])).toBeNull();
    expect(gradeChoice('calculation', [], [])).toBeNull();
    expect(gradeChoice('comprehensive', [], ['A'])).toBeNull();
    expect(gradeChoice('short_answer', [], [])).toBeNull();
  });
});

describe('AI 响应 schema', () => {
  it('接受宽松类型的合法响应', () => {
    const r = aiBlockResponseSchema.safeParse({
      questions: [
        {
          displayNo: 1,
          kind: 'single_choice',
          stem: '题干',
          options: [
            { key: 'A', text: '甲' },
            { key: 'B', text: '乙' },
          ],
          correctKeys: ['A'],
          explanation: '',
          confidence: 0.9,
          warnings: [],
          sourceExcerpt: '1. 题干',
          pageStart: 2,
          pageEnd: 2,
        },
      ],
    });
    expect(r.success).toBe(true);
    if (r.success) {
      expect(r.data.questions[0].displayNo).toBe('1');
      expect(r.data.questions[0].explanation).toBeNull();
    }
  });

  it('拒绝缺题号的响应', () => {
    const r = aiBlockResponseSchema.safeParse({
      questions: [{ displayNo: '', kind: 'single_choice', stem: '题干', options: [], correctKeys: [] }],
    });
    expect(r.success).toBe(false);
  });

  it('拒绝题型枚举外的值', () => {
    const r = aiBlockResponseSchema.safeParse({
      questions: [{ displayNo: '1', kind: 'essay', stem: '题干', options: [], correctKeys: [] }],
    });
    expect(r.success).toBe(false);
  });

  it('拒绝非 JSON 截断字符串', () => {
    const truncated = '{"questions":[{"displayNo":"1","kind":"single_choice","stem":"题';
    expect(() => aiBlockResponseSchema.parse(JSON.parse(truncated))).toThrow();
  });
});

describe('其他 DTO schema', () => {
  it('jobSnapshot 合法对象通过', () => {
    const r = jobSnapshotSchema.safeParse({
      id: 'j1',
      chapterId: 'c1',
      status: 'running',
      provider: 'volcengine',
      model: 'doubao-seed-2-2-turbo-261215',
      currentBlock: 1,
      totalBlocks: 3,
      completedBlocks: 1,
      failedBlocks: 0,
      suspiciousCount: 2,
      promptTokens: 1000,
      completionTokens: 300,
      estimatedCostYuan: 0.01,
      resumable: true,
      errorCode: null,
      errorMessage: null,
      createdAt: '2026-12-25T00:00:00Z',
      updatedAt: '2026-12-25T00:00:01Z',
      finishedAt: null,
    });
    expect(r.success).toBe(true);
  });

  it('normalizeKeys 去重并大写', () => {
    expect(normalizeKeys(['a', 'B', 'A', ' '])).toEqual(['A', 'B']);
  });
});

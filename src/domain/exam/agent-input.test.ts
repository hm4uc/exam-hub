import { describe, expect, it } from 'vitest';
import { fromAgentQuestion, fromAgentQuestions, toAgentQuestion, type AgentQuestion } from './agent-input';

const mcq: AgentQuestion = { type: 'mcq', stem: 'Tính \\(\\frac{1}{2}+1\\)', choices: ['1', '\\(\\frac{3}{2}\\)', '2', '3'], answer: 'b' };

describe('câu hỏi do AI gửi qua MCP', () => {
  it('gán nhãn, phần, vị trí và chuẩn hoá đáp án cho cả 3 dạng', () => {
    const r = fromAgentQuestions([
      mcq,
      { type: 'tf', stem: 'Xét các mệnh đề', choices: ['x', 'y', 'z', 't'], answer: 'Đ, S, S, Đ' },
      { type: 'short', stem: 'Tính', answer: '0,33 | 1/3' },
    ], 5);
    expect(r.errors).toEqual([]);
    expect(r.questions.map((q) => [q.position, q.part, q.answer])).toEqual([[5, 'I', 'B'], [6, 'II', 'ĐSSĐ'], [7, 'III', ['0,33', '1/3']]]);
    expect(r.questions[0].choices.map((c) => c.label).join('')).toBe('ABCD');
    expect(r.questions[1].choices.map((c) => c.label).join('')).toBe('abcd');
  });

  it('báo lỗi kèm số câu khi đáp án không hợp lệ', () => {
    expect(fromAgentQuestion({ ...mcq, answer: 'E' }, 3).errors.join()).toMatch(/Câu 3: chưa chọn đáp án đúng/);
    expect(fromAgentQuestion({ type: 'tf', stem: 's', choices: ['x', 'y', 'z'], answer: 'ĐS' }, 1).errors.join()).toMatch(/đủ 3 ý/);
    expect(fromAgentQuestion({ type: 'short', stem: 's', answer: 'x = 2' }, 1).errors.join()).toMatch(/phải là số/);
  });

  it('bắt LaTeX hỏng trước khi lưu', () => {
    expect(fromAgentQuestion({ ...mcq, stem: 'Tính \\(\frac{1}{2}\\)' }, 1).errors.join()).toMatch(/ký tự điều khiển/);
    expect(fromAgentQuestion({ ...mcq, stem: 'Tính \\(\\frac{1}{2}' }, 1).errors.join()).toMatch(/thiếu cặp/);
    expect(fromAgentQuestion({ ...mcq, stem: 'Tính \\(\\khongcolenh\\)' }, 1).errors.join()).toMatch(/Công thức lỗi/);
    expect(fromAgentQuestion({ ...mcq, stem: 'Tính \\[x\\]' }, 1).errors.join()).toMatch(/không dùng/);
    expect(fromAgentQuestion({ ...mcq, stem: 'Tính $x+1$' }, 1)).toMatchObject({ errors: [], warnings: [expect.stringMatching(/dấu \$/)] });
  });

  it('đọc ra rồi gửi lại thì không đổi', () => {
    for (const q of [mcq, { type: 'short', stem: 's', answer: '1|2' } as AgentQuestion]) {
      const a = fromAgentQuestion(q, 1).question;
      expect(fromAgentQuestion(toAgentQuestion(a), 1).question).toEqual(a);
    }
  });
});

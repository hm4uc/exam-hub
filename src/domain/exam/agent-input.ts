// Câu hỏi do AI ngoài gửi vào (qua MCP) → QuestionInput. Dạng gửi được giữ thật phẳng để mô hình nào cũng điền đúng:
// phương án là mảng chữ (nhãn A–F / a–d tự gán), đáp án luôn là một chuỗi.
import { QuestionInputSchema } from './question-io';
import { renderRich } from './render';
import type { QType, QuestionInput } from './types';

export interface AgentQuestion {
  type: QType;
  part?: string | null;
  stem: string;
  choices?: string[];
  /** mcq "B" | tf "ĐSSĐ" | short "0,5" hoặc "0,33|0,3" khi chấp nhận nhiều đáp số */
  answer: string;
  solution?: string | null;
  points?: number | null;
}

const LABELS: Record<QType, string> = { mcq: 'ABCDEF', tf: 'abcd', short: '' };
const DEFAULT_PART: Record<QType, string> = { mcq: 'I', tf: 'II', short: 'III' };

/** Lỗi thường gặp khi mô hình viết LaTeX trong JSON; bắt ở đây để nó tự sửa thay vì lưu đề hỏng. */
function textProblems(s: string): { errors: string[]; warnings: string[] } {
  const errors: string[] = [], warnings: string[] = [];
  // "\frac", "\times" viết một dấu \ trong JSON sẽ thành ký tự điều khiển (form feed, tab…)
  if (/[\x00-\x09\x0b-\x1f]/.test(s)) errors.push('có ký tự điều khiển, thường do lệnh LaTeX thiếu dấu \\ khi viết trong JSON (phải là "\\\\frac")');
  if ((s.match(/\\\(/g) ?? []).length !== (s.match(/\\\)/g) ?? []).length) errors.push('thiếu cặp \\( … \\) bao công thức');
  if (/\\\[|\$\$/.test(s)) errors.push('công thức phải đặt trong \\( … \\), không dùng \\[ … \\] hoặc $$');
  else if (/\$[^$\n]+\$/.test(s)) warnings.push('có cặp dấu $ sẽ hiện nguyên chữ; nếu là công thức hãy đổi sang \\( … \\)');
  errors.push(...renderRich(s).errors);
  return { errors, warnings };
}

export function fromAgentQuestion(q: AgentQuestion, position: number): { question: QuestionInput; errors: string[]; warnings: string[] } {
  const errors: string[] = [], warnings: string[] = [];
  const texts = q.type === 'short' ? [] : (q.choices ?? []);
  const answer = q.answer.trim();
  const question: QuestionInput = {
    position,
    part: q.part === undefined ? DEFAULT_PART[q.type] : q.part?.trim() || null,
    type: q.type,
    stem: q.stem.trim(),
    choices: texts.map((text, i) => ({ label: LABELS[q.type][i] ?? '?', text: text.trim() })),
    answer: q.type === 'mcq' ? answer.toUpperCase() : q.type === 'tf' ? answer.replace(/[\s,;-]+/g, '') : answer.split('|').map((x) => x.trim()),
    solution: q.solution?.trim() || null,
    points: q.points ?? null,
  };
  const at = `Câu ${position}: `;
  if (!question.stem) errors.push(`${at}thiếu nội dung câu hỏi`);
  const fields: [string, string][] = [
    ['đề bài', question.stem],
    ...question.choices.map((c): [string, string] => [`${q.type === 'tf' ? 'ý' : 'phương án'} ${c.label}`, c.text]),
    ['lời giải', question.solution ?? ''],
  ];
  for (const [name, text] of fields) {
    if (!text && name !== 'lời giải' && name !== 'đề bài') errors.push(`${at}${name} đang trống`);
    const p = textProblems(text);
    errors.push(...p.errors.map((e) => `${at}${name}: ${e}`));
    warnings.push(...p.warnings.map((w) => `${at}${name}: ${w}`));
  }
  const parsed = QuestionInputSchema.safeParse(question);
  if (!parsed.success) errors.push(...parsed.error.issues.map((i) => (i.message.startsWith('Câu ') ? i.message : `${at}${i.path.join('.')}: ${i.message}`)));
  return { question, errors, warnings };
}

export function fromAgentQuestions(list: AgentQuestion[], firstPosition = 1) {
  const all = list.map((q, i) => fromAgentQuestion(q, firstPosition + i));
  return { questions: all.map((x) => x.question), errors: all.flatMap((x) => x.errors), warnings: all.flatMap((x) => x.warnings) };
}

/** Chiều ngược lại: câu đang lưu → dạng AI đọc và gửi lại được. */
export function toAgentQuestion(q: Pick<QuestionInput, 'part' | 'type' | 'stem' | 'choices' | 'answer' | 'solution' | 'points'>): AgentQuestion {
  return {
    type: q.type,
    part: q.part,
    stem: q.stem,
    ...(q.type === 'short' ? {} : { choices: q.choices.map((c) => c.text) }),
    answer: Array.isArray(q.answer) ? q.answer.join('|') : q.answer,
    solution: q.solution,
    points: q.points,
  };
}

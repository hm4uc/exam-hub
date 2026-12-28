import 'server-only';
import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import { QuestionInputSchema, toQuestionRow } from '@/domain/exam/question-io';
import { autoScoring, isAutoScoring } from '@/domain/exam/scoring';
import type { QType, QuestionInput, Scoring } from '@/domain/exam/types';

// Nghiệp vụ Đề thi dùng chung cho web (Server Action) và AI (MCP). `db` luôn là client mang danh tính người gọi,
// nên RLS quyết định họ thấy và sửa được gì; ở đây không kiểm tra quyền, không đụng tới cache hay chuyển trang.

export type Result<T> = ({ ok: true } & T) | { ok: false; error: string };
export const MAX_QUESTIONS = 200;

const CreateSchema = z.object({
  title: z.string().trim().min(1, 'Nhập tên đề.').max(200),
  sourcePath: z.string().max(500).nullable(),
  questions: z.array(QuestionInputSchema).min(1, 'Đề cần ít nhất 1 câu.').max(MAX_QUESTIONS),
});
export interface CreateExamInput { title: string; sourcePath: string | null; questions: QuestionInput[] }

export async function createExam(db: SupabaseClient, input: CreateExamInput, status: 'draft' | 'published'): Promise<Result<{ id: string; title: string; count: number }>> {
  const parsed = CreateSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0].message };
  const { title, sourcePath, questions } = parsed.data;
  const { data: exam, error } = await db
    .from('exams')
    .insert({ title, source_path: sourcePath, status, scoring: autoScoring(questions) })
    .select('id')
    .single();
  if (error || !exam) return { ok: false, error: 'Chưa lưu được đề. Hãy thử lại.' };
  const { error: qErr } = await db.from('questions').insert(questions.map((q) => ({ ...toQuestionRow(q), exam_id: exam.id })));
  if (qErr) {
    await db.from('exams').delete().eq('id', exam.id);
    return { ok: false, error: 'Chưa lưu được câu hỏi. Hãy thử lại.' };
  }
  return { ok: true, id: exam.id, title, count: questions.length };
}

/** Thêm câu vào cuối đề. Người gọi phải chắc đề chưa có Bài làm: bài đã làm không có câu mới nên sẽ bị trừ điểm. */
export async function appendQuestions(db: SupabaseClient, examId: string, questions: QuestionInput[]): Promise<Result<{ count: number }>> {
  const [{ data: exam }, { data: before }] = await Promise.all([
    db.from('exams').select('scoring').eq('id', examId).maybeSingle(),
    db.from('questions').select('type, points').eq('exam_id', examId),
  ]);
  if (!exam || !before) return { ok: false, error: 'Không tìm thấy đề.' };
  if (before.length + questions.length > MAX_QUESTIONS) return { ok: false, error: `Mỗi đề tối đa ${MAX_QUESTIONS} câu.` };
  const { error } = await db.from('questions').insert(questions.map((q) => ({ ...toQuestionRow(q), exam_id: examId })));
  if (error) return { ok: false, error: 'Chưa lưu được câu hỏi. Hãy thử lại.' };
  const old = before as { type: QType; points: number | null }[];
  const scoring = exam.scoring as Scoring;
  if (isAutoScoring(scoring, old)) {
    await db.from('exams').update({ scoring: autoScoring([...old, ...questions], scoring.scale10) }).eq('id', examId);
  }
  return { ok: true, count: old.length + questions.length };
}

export async function updateQuestion(db: SupabaseClient, id: string, input: QuestionInput): Promise<Result<{ examId: string }>> {
  const parsed = QuestionInputSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0].message };
  const { data, error } = await db.from('questions').update(toQuestionRow(parsed.data)).eq('id', id).select('exam_id').single();
  if (error || !data) return { ok: false, error: 'Chưa lưu được câu hỏi.' };
  return { ok: true, examId: data.exam_id };
}

export const ScoringSchema = z.object({
  mcq: z.number().min(0).max(10), tf: z.number().min(0).max(10), short: z.number().min(0).max(10), scale10: z.boolean(),
});
const MetaSchema = z.object({ title: z.string().trim().min(1, 'Nhập tên đề.').max(200), scoring: ScoringSchema });

export async function updateExamMeta(db: SupabaseClient, id: string, input: { title: string; scoring: Scoring }): Promise<Result<object>> {
  const parsed = MetaSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0].message };
  const { error } = await db.from('exams').update(parsed.data).eq('id', id);
  return error ? { ok: false, error: 'Chưa lưu được.' } : { ok: true };
}

export async function deleteQuestion(db: SupabaseClient, id: string): Promise<Result<{ examId: string }>> {
  const { data: q } = await db.from('questions').select('exam_id').eq('id', id).single();
  if (!q) return { ok: false, error: 'Không tìm thấy câu hỏi.' };
  const { data: asgs } = await db.from('assignments').select('id').eq('exam_id', q.exam_id);
  const asgIds = (asgs ?? []).map((a) => a.id);
  if (asgIds.length) {
    const { count, error: countError } = await db.from('attempts').select('id', { count: 'exact', head: true }).in('assignment_id', asgIds);
    if (countError) return { ok: false, error: 'Chưa kiểm tra được bài làm của đề. Hãy thử lại.' };
    if (count) return { ok: false, error: 'Đề đã có học sinh làm nên không xoá câu được. Bạn vẫn sửa nội dung, đáp án được.' };
  }
  const [{ data: exam }, { data: before }] = await Promise.all([
    db.from('exams').select('scoring').eq('id', q.exam_id).single(),
    db.from('questions').select('id, type, points').eq('exam_id', q.exam_id),
  ]);
  const { error } = await db.from('questions').delete().eq('id', id);
  if (error) return { ok: false, error: 'Chưa xoá được câu hỏi.' };
  // Thang điểm còn là thang chia tự động → chia lại theo số câu mới. Giáo viên đã tự chỉnh thì giữ nguyên.
  const all = (before ?? []) as { id: string; type: QType; points: number | null }[];
  const scoring = exam?.scoring as Scoring | undefined;
  if (scoring && isAutoScoring(scoring, all)) {
    await db.from('exams').update({ scoring: autoScoring(all.filter((x) => x.id !== id), scoring.scale10) }).eq('id', q.exam_id);
  }
  return { ok: true, examId: q.exam_id };
}

/** Xoá đề cùng các link chưa ai làm; đề đã có Bài làm thì từ chối (phải xoá bài giao trước). */
export async function deleteExam(db: SupabaseClient, id: string): Promise<Result<object>> {
  const { data: asgs } = await db.from('assignments').select('id').eq('exam_id', id);
  const asgIds = (asgs ?? []).map((a) => a.id);
  if (asgIds.length) {
    const { count, error: countError } = await db.from('attempts').select('id', { count: 'exact', head: true }).in('assignment_id', asgIds);
    if (countError) return { ok: false, error: 'Chưa kiểm tra được bài làm của đề. Hãy thử lại.' };
    if (count) return { ok: false, error: `Đề đang có ${count} bài làm của học sinh. Hãy xoá bài giao trước nếu chắc chắn muốn xoá đề.` };
    // Chưa có ai làm → dọn luôn các link trống gắn với đề này để xoá đề thuận tiện
    await db.from('assignments').delete().in('id', asgIds);
  }
  const { data: ex } = await db.from('exams').select('source_path').eq('id', id).single();
  const { error } = await db.from('exams').delete().eq('id', id);
  if (!ex || error) return { ok: false, error: 'Chưa xoá được đề.' };
  if (ex.source_path) await db.storage.from('exam-files').remove([ex.source_path]);
  return { ok: true };
}

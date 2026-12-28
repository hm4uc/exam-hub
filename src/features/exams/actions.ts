'use server';
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import type { QuestionInput, Scoring } from '@/domain/exam/types';
import { requireTeacher } from '@/server/auth';
import { supabaseServer } from '@/server/supabase/server';
import { recordTrace } from '@/server/trace';
import * as service from './service';

export type ActionResult = { ok: true; id?: string; message?: string } | { ok: false; error: string };

export async function createExam(input: { title: string; sourcePath: string | null; questions: QuestionInput[] }): Promise<ActionResult> {
  const me = await requireTeacher();
  const supabase = await supabaseServer();
  const exam = await service.createExam(supabase, input, 'published');
  if (!exam.ok) return exam;

  // Tự động tạo sẵn 1 link làm bài nhanh (mở ngay, tự do không cần lớp, 45 phút, chỉ xem điểm)
  const { data: quick } = await supabase
    .from('assignments')
    .insert({
      exam_id: exam.id,
      class_id: null,
      title: exam.title,
      opens_at: new Date().toISOString(),
      closes_at: null,
      duration_minutes: 45,
      max_attempts: 1,
      shuffle_questions: true,
      shuffle_choices: true,
      access_password: null,
      // Link mở cho khách (có thể làm lại bằng cách xoá cookie): mặc định chỉ cho xem điểm, không lộ đáp án.
      // Giáo viên bật "xem đáp án" ở trang bài giao khi cần.
      result_mode: 'score',
      result_release: 'on_submit',
      restrict_to_class: false,
      is_quick_link: true,
    })
    .select('id, code')
    .maybeSingle();

  void recordTrace({
    level: 'info',
    category: 'admin',
    event: 'exam_created',
    user_id: me.id,
    username: me.username,
    assignment_code: quick?.code ?? null,
    path: '/gv/de/moi',
    message: `Tạo đề "${exam.title}" (${exam.count} câu)`,
    meta: { exam_id: exam.id, quick_assignment_id: quick?.id ?? null },
  });

  revalidatePath('/gv');
  revalidatePath('/gv/de');
  return { ok: true, id: exam.id };
}

export async function updateQuestion(id: string, input: QuestionInput): Promise<ActionResult> {
  await requireTeacher();
  const res = await service.updateQuestion(await supabaseServer(), id, input);
  if (!res.ok) return res;
  revalidatePath(`/gv/de/${res.examId}`);
  return { ok: true, message: 'Đã lưu. Các bài đã nộp được chấm lại theo đáp án mới.' };
}

export async function deleteQuestion(id: string): Promise<ActionResult> {
  await requireTeacher();
  const res = await service.deleteQuestion(await supabaseServer(), id);
  if (!res.ok) return res;
  revalidatePath(`/gv/de/${res.examId}`);
  return { ok: true };
}

export async function updateExamMeta(id: string, input: { title: string; scoring: Scoring }): Promise<ActionResult> {
  await requireTeacher();
  const res = await service.updateExamMeta(await supabaseServer(), id, input);
  if (!res.ok) return res;
  revalidatePath(`/gv/de/${id}`);
  return { ok: true, message: 'Đã lưu.' };
}

export async function setExamStatus(id: string, status: 'draft' | 'published'): Promise<ActionResult> {
  await requireTeacher();
  const supabase = await supabaseServer();
  await supabase.from('exams').update({ status }).eq('id', id);
  revalidatePath(`/gv/de/${id}`);
  revalidatePath('/gv/de');
  return { ok: true };
}

export async function deleteExam(id: string): Promise<ActionResult> {
  await requireTeacher();
  const res = await service.deleteExam(await supabaseServer(), id);
  if (!res.ok) return res;
  revalidatePath('/gv');
  revalidatePath('/gv/de');
  redirect('/gv/de');
}

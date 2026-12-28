import 'server-only';
import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import { fromAgentQuestion, fromAgentQuestions, toAgentQuestion, type AgentQuestion } from '@/domain/exam/agent-input';
import { totalPoints } from '@/domain/exam/scoring';
import type { QuestionInput, Scoring } from '@/domain/exam/types';
import * as assignments from '@/features/assignments/service';
import * as exams from '@/features/exams/service';
import * as roster from '@/features/roster/service';
import { Id, attemptCounts, contains, fail, read, readOne, type Count, type Kit } from '../kit';

// Công cụ cho Đề thi, Bài giao, Lớp.

const When = z.iso.datetime({ offset: true });

const questionShape = {
  type: z.enum(['mcq', 'tf', 'short']).describe('mcq = trắc nghiệm chọn 1; tf = Đúng/Sai nhiều ý; short = trả lời ngắn bằng số. Không hỗ trợ tự luận.'),
  part: z.string().max(10).optional().describe('Phần của đề, ví dụ "I". Bỏ trống: mcq → I, tf → II, short → III.'),
  stem: z.string().max(20000).describe('Đề bài, không kèm "Câu 1:". Công thức LaTeX trong \\( … \\).'),
  choices: z.array(z.string().max(10000)).max(6).optional().describe('mcq: 2–6 phương án; tf: 2–4 ý; short: bỏ trống. Không ghi nhãn A./a).'),
  answer: z.string().max(500).describe('mcq: chữ cái, ví dụ "B". tf: mỗi ý một chữ Đ hoặc S, ví dụ "ĐSSĐ". short: số, ví dụ "-2,5" hoặc "3/4"; nhiều đáp số chấp nhận được thì ngăn bằng |, ví dụ "0,33|0,3".'),
  solution: z.string().max(50000).optional().describe('Lời giải, nếu có.'),
  points: z.number().min(0).max(100).optional().describe('Điểm riêng của câu. Nên bỏ trống để hệ thống tự chia thang 10.'),
};
const Question = z.object(questionShape);

const settings = {
  title: z.string().trim().min(1).max(200).optional().describe('Tên hiện cho học sinh.'),
  class_id: z.uuid().nullable().optional().describe('Lớp được giao (list_classes). null = link tự do, ai có link cũng làm được.'),
  restrict_to_class: z.boolean().optional().describe('true = chỉ học sinh đăng nhập đúng lớp mới làm được. Chỉ có tác dụng khi có class_id.'),
  opens_at: When.optional().describe('Giờ mở.'),
  closes_at: When.nullable().optional().describe('Giờ đóng. null = không đóng.'),
  duration_minutes: z.int().min(1).max(600).optional().describe('Thời gian làm bài (phút).'),
  max_attempts: z.int().min(1).max(20).optional().describe('Số lượt làm tối đa.'),
  shuffle_questions: z.boolean().optional().describe('Đảo thứ tự câu trong từng phần.'),
  shuffle_choices: z.boolean().optional().describe('Đảo phương án trắc nghiệm.'),
  access_password: z.string().max(40).nullable().optional().describe('Mật khẩu vào bài. null = không cần.'),
  result_mode: z.enum(['none', 'score', 'score_answers']).optional().describe('Học sinh xem được gì sau khi nộp: không gì cả / điểm / điểm + đáp án và lời giải.'),
  result_release: z.enum(['on_submit', 'after_close']).optional().describe('Hiện kết quả ngay khi nộp hay sau giờ đóng.'),
};

const ASG = 'id, code, title, exam_id, class_id, restrict_to_class, opens_at, closes_at, duration_minutes, max_attempts, shuffle_questions, shuffle_choices, access_password, result_mode, result_release';
interface AsgRow {
  id: string; code: string; title: string; exam_id: string; class_id: string | null; restrict_to_class: boolean; opens_at: string; closes_at: string | null;
  duration_minutes: number; max_attempts: number; shuffle_questions: boolean; shuffle_choices: boolean; access_password: string | null;
  result_mode: 'none' | 'score' | 'score_answers'; result_release: 'on_submit' | 'after_close';
}
type QuestionRow = QuestionInput & { id: string; exam_id: string };

const getAssignment = async (db: SupabaseClient, id: string) =>
  readOne(await db.from('assignments').select(ASG).eq('id', id).maybeSingle(), 'bài giao') as AsgRow;

/** Đổi đáp án/điểm sẽ chấm lại mọi bài đã nộp: bắt AI hỏi giáo viên trước. */
async function guardRegrade(db: SupabaseClient, examId: string, confirmed: boolean | undefined) {
  const submitted = (await attemptCounts(db, examId)).reduce((s, c) => s + c.submitted, 0);
  if (submitted && !confirmed) fail(`Đề này đã có ${submitted} bài nộp; thay đổi này sẽ chấm lại và có thể đổi điểm các bài đó. Hãy hỏi giáo viên, được đồng ý thì gọi lại với confirm_regrade = true.`);
  return submitted;
}
const ConfirmRegrade = z.boolean().optional().describe('Chỉ đặt true sau khi giáo viên đồng ý chấm lại các bài đã nộp.');

export function contentTools({ db, origin, tool }: Kit) {
  const reviewUrl = (examId: string) => `${origin}/gv/de/${examId}`;
  const assignmentView = (a: AsgRow, count?: Count) => {
    const { access_password, code, ...rest } = a, now = new Date();
    const state = new Date(a.opens_at) > now ? 'upcoming' : a.closes_at && new Date(a.closes_at) <= now ? 'closed' : 'open';
    return { ...rest, state, has_password: !!access_password, student_link: `${origin}/${code}`, manage_url: `${origin}/gv/bai-giao/${a.id}`, ...(count ? { attempts: count.total, submitted: count.submitted } : {}) };
  };

  const convert = (list: AgentQuestion[], first = 1) => {
    const r = fromAgentQuestions(list, first);
    if (r.errors.length) fail(`Chưa lưu gì. Hãy sửa rồi gửi lại:\n- ${r.errors.slice(0, 30).join('\n- ')}`);
    return r;
  };

  // ───────────── Đọc

  tool('list_exams', {
    title: 'Danh sách đề', description: 'Liệt kê đề thi của giáo viên, mới nhất trước. Dùng để tìm exam_id và tránh tạo đề trùng.',
    input: { search: z.string().max(100).optional().describe('Lọc theo tên đề.'), limit: z.int().min(1).max(50).default(20) },
  }, async ({ search, limit }) => {
    let q = db.from('exams').select('id, title, status, created_at, questions(count)').order('created_at', { ascending: false }).limit(limit);
    if (search?.trim()) q = q.ilike('title', contains(search));
    return {
      exams: read(await q).map(({ questions, ...e }) => ({ ...e, question_count: (questions as unknown as { count: number }[])[0]?.count ?? 0, review_url: reviewUrl(e.id) })),
    };
  });

  tool('get_exam', {
    title: 'Xem một đề', description: 'Xem toàn bộ câu hỏi (kèm question_id, đáp án, lời giải), thang điểm và các bài giao của một đề.',
    input: { exam_id: Id('đề') },
  }, async ({ exam_id }) => {
    const [examRes, qRes, aRes, counts] = await Promise.all([
      db.from('exams').select('id, title, status, scoring').eq('id', exam_id).maybeSingle(),
      db.from('questions').select('id, position, part, type, stem, choices, answer, solution, points').eq('exam_id', exam_id).order('position'),
      db.from('assignments').select(ASG).eq('exam_id', exam_id).order('created_at', { ascending: false }),
      attemptCounts(db, exam_id),
    ]);
    const exam = readOne(examRes, 'đề');
    const questions = read(qRes) as QuestionRow[];
    return {
      ...exam, total_points: totalPoints(questions, exam.scoring as Scoring), review_url: reviewUrl(exam.id),
      questions: questions.map((q) => ({ question_id: q.id, position: q.position, ...toAgentQuestion(q) })),
      assignments: (read(aRes) as AsgRow[]).map((a) => assignmentView(a, counts.find((c) => c.assignment_id === a.id))),
    };
  });

  tool('list_classes', {
    title: 'Danh sách lớp', description: 'Liệt kê các lớp của giáo viên để lấy class_id.',
    input: { include_archived: z.boolean().default(false) },
  }, async ({ include_archived }) => {
    let q = db.from('classes').select('id, name, school_year, archived_at').order('name');
    if (!include_archived) q = q.is('archived_at', null);
    return { classes: read(await q).map(({ archived_at, ...c }) => ({ ...c, archived: !!archived_at })) };
  });

  tool('list_assignments', {
    title: 'Danh sách bài giao', description: 'Liệt kê các bài đã giao, mới nhất trước: link học sinh, trạng thái, cấu hình, số lượt làm.',
    input: { exam_id: Id('đề').optional(), limit: z.int().min(1).max(50).default(20) },
  }, async ({ exam_id, limit }) => {
    let q = db.from('assignments').select(ASG).order('created_at', { ascending: false }).limit(limit);
    if (exam_id) q = q.eq('exam_id', exam_id);
    const [rows, counts] = await Promise.all([q, attemptCounts(db, exam_id)]);
    return { server_time: new Date().toISOString(), assignments: (read(rows) as AsgRow[]).map((a) => assignmentView(a, counts.find((c) => c.assignment_id === a.id))) };
  });

  // ───────────── Đề thi

  tool('create_exam', {
    title: 'Tạo đề nháp',
    description: 'Tạo đề mới ở dạng NHÁP (học sinh chưa thấy). Điểm tự chia thang 10. Trả exam_id để gọi tiếp publish_exam. Đề dài thì gửi khoảng 20 câu rồi gọi add_questions. Đáp án lấy từ tài liệu của giáo viên, không bịa.',
    input: { title: z.string().trim().min(1).max(200).describe('Tên đề.'), questions: z.array(Question).min(1).max(100) }, write: true,
  }, async ({ title, questions }) => {
    const c = convert(questions);
    const r = await exams.createExam(db, { title, sourcePath: null, questions: c.questions }, 'draft');
    if (!r.ok) return fail(r.error);
    return { exam_id: r.id, status: 'draft', question_count: r.count, review_url: reviewUrl(r.id), warnings: c.warnings, next: 'Gọi publish_exam để phát hành và lấy link cho học sinh.' };
  });

  tool('add_questions', {
    title: 'Thêm câu vào đề', description: 'Thêm câu vào cuối một đề chưa có ai làm. Thang điểm tự chia lại nếu giáo viên chưa tự chỉnh.',
    input: { exam_id: Id('đề'), questions: z.array(Question).min(1).max(100) }, write: true,
  }, async ({ exam_id, questions }) => {
    const [last, counts] = await Promise.all([
      db.from('questions').select('position').eq('exam_id', exam_id).order('position', { ascending: false }).limit(1),
      attemptCounts(db, exam_id),
    ]);
    if (counts.some((c) => c.total)) fail('Đề đã có học sinh làm nên không thêm câu được. Hãy tạo đề mới.');
    const c = convert(questions, (read(last)[0]?.position ?? 0) + 1);
    const r = await exams.appendQuestions(db, exam_id, c.questions);
    if (!r.ok) return fail(r.error);
    return { exam_id, question_count: r.count, review_url: reviewUrl(exam_id), warnings: c.warnings };
  });

  tool('update_question', {
    title: 'Sửa câu hỏi', description: 'Sửa một câu (question_id lấy từ get_exam). Chỉ gửi trường cần đổi; các trường khác giữ nguyên.',
    input: {
      question_id: Id('câu hỏi'), ...z.object(questionShape).partial().shape,
      solution: questionShape.solution.nullable(), points: questionShape.points.nullable(), confirm_regrade: ConfirmRegrade,
    },
    write: true, overwrites: true,
  }, async ({ question_id, confirm_regrade, ...patch }) => {
    const row = readOne(await db.from('questions').select('id, exam_id, position, part, type, stem, choices, answer, solution, points').eq('id', question_id).maybeSingle(), 'câu hỏi') as QuestionRow;
    const changes = Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined));
    if (!Object.keys(changes).length) fail('Chưa có trường nào cần sửa.');
    const c = fromAgentQuestion({ ...toAgentQuestion(row), ...changes }, row.position);
    if (c.errors.length) fail(`Chưa lưu gì. Hãy sửa rồi gửi lại:\n- ${c.errors.join('\n- ')}`);
    const rescored = JSON.stringify([c.question.answer, c.question.points]) !== JSON.stringify([row.answer, row.points]);
    const structure = c.question.type !== row.type || c.question.choices.length !== row.choices.length;
    if (structure && (await attemptCounts(db, row.exam_id)).some((x) => x.total)) fail('Đề đã có học sinh làm nên không đổi dạng câu hay số phương án được. Vẫn sửa nội dung và đáp án được.');
    const regraded = rescored ? await guardRegrade(db, row.exam_id, confirm_regrade) : 0;
    const r = await exams.updateQuestion(db, question_id, c.question);
    if (!r.ok) return fail(r.error);
    return { exam_id: row.exam_id, question_id, regraded_submissions: regraded, warnings: c.warnings, review_url: reviewUrl(row.exam_id) };
  });

  tool('update_exam', {
    title: 'Sửa tên, thang điểm của đề', description: 'Đổi tên đề hoặc điểm mỗi dạng câu. scale10 = true thì quy tổng về thang 10.',
    input: { exam_id: Id('đề'), title: z.string().trim().min(1).max(200).optional(), scoring: exams.ScoringSchema.partial().optional().describe('Điểm mỗi câu theo dạng; chỉ gửi giá trị cần đổi.'), confirm_regrade: ConfirmRegrade },
    write: true, overwrites: true,
  }, async ({ exam_id, title, scoring, confirm_regrade }) => {
    if (!title && !scoring) fail('Chưa có gì cần sửa.');
    const exam = readOne(await db.from('exams').select('title, scoring').eq('id', exam_id).maybeSingle(), 'đề');
    const old = exam.scoring as Scoring;
    const next: Scoring = { ...old, ...scoring };
    const rescored = (Object.keys(next) as (keyof Scoring)[]).some((k) => next[k] !== old[k]);
    const regraded = rescored ? await guardRegrade(db, exam_id, confirm_regrade) : 0;
    const r = await exams.updateExamMeta(db, exam_id, { title: title ?? exam.title, scoring: next });
    if (!r.ok) return fail(r.error);
    return { exam_id, title: title ?? exam.title, scoring: next, regraded_submissions: regraded };
  });

  tool('delete_question', {
    title: 'Xoá câu hỏi', description: 'Xoá vĩnh viễn một câu khỏi đề chưa có ai làm. Thang điểm tự chia lại nếu chưa bị chỉnh tay.',
    input: { question_id: Id('câu hỏi') }, write: true, overwrites: true,
  }, async ({ question_id }) => {
    const r = await exams.deleteQuestion(db, question_id);
    return r.ok ? { exam_id: r.examId, deleted_question_id: question_id } : fail(r.error);
  });

  tool('delete_exam', {
    title: 'Xoá đề', description: 'Xoá vĩnh viễn một đề cùng các link chưa ai làm. Đề đã có bài làm thì phải delete_assignment các bài giao đó trước.',
    input: { exam_id: Id('đề') }, write: true, overwrites: true,
  }, async ({ exam_id }) => {
    readOne(await db.from('exams').select('id').eq('id', exam_id).maybeSingle(), 'đề');
    const r = await exams.deleteExam(db, exam_id);
    return r.ok ? { exam_id, deleted: true } : fail(r.error);
  });

  // ───────────── Bài giao

  /** Gộp cấu hình AI gửi lên cấu hình đang có, rồi kiểm tra bằng đúng schema của form trên web. */
  const mergeSettings = (base: Omit<AsgRow, 'id' | 'code' | 'exam_id'>, s: Partial<{ [K in keyof typeof settings]: z.output<(typeof settings)[K]> }>) => {
    const v = { ...base, ...Object.fromEntries(Object.entries(s).filter(([, x]) => x !== undefined)) };
    return { ...v, class_id: v.class_id ?? '', closes_at: v.closes_at ?? '', access_password: v.access_password ?? '' };
  };

  tool('publish_exam', {
    title: 'Phát hành đề, tạo link', description: 'Tạo bài giao từ một đề và trả student_link để gửi học sinh. Mặc định: mở ngay, không đóng, link tự do, 45 phút, 1 lượt, đảo câu và phương án, học sinh chỉ xem điểm. Mỗi lần gọi tạo một link mới; muốn đổi link đã có thì dùng update_assignment.',
    input: { exam_id: Id('đề'), ...settings }, write: true,
  }, async ({ exam_id, ...s }) => {
    const exam = readOne(await db.from('exams').select('title, questions(count)').eq('id', exam_id).maybeSingle(), 'đề');
    if (!(exam.questions as unknown as { count: number }[])[0]?.count) fail('Đề chưa có câu hỏi nào.');
    const base = {
      title: exam.title as string, class_id: null, restrict_to_class: false, opens_at: new Date().toISOString(), closes_at: null, duration_minutes: 45, max_attempts: 1,
      shuffle_questions: true, shuffle_choices: true, access_password: null, result_mode: 'score' as const, result_release: 'on_submit' as const,
    };
    const parsed = assignments.AssignmentCreateSchema.safeParse({ exam_id, ...mergeSettings(base, s) });
    if (!parsed.success) return fail(parsed.error.issues[0].message);
    const created = (await assignments.createAssignment(db, parsed.data)) ?? fail('Chưa tạo được link. Kiểm tra lại class_id rồi thử lại.');
    return { ...assignmentView(await getAssignment(db, created.id)), exam_id };
  });

  tool('update_assignment', {
    title: 'Sửa cấu hình bài giao', description: 'Đổi cấu hình một bài giao (giờ mở/đóng, thời gian, số lượt, lớp, mật khẩu, cách xem kết quả). Chỉ gửi trường cần đổi. Link giữ nguyên.',
    input: { assignment_id: Id('bài giao'), ...settings }, write: true, overwrites: true,
  }, async ({ assignment_id, ...s }) => {
    const parsed = assignments.AssignmentUpdateSchema.safeParse(mergeSettings(await getAssignment(db, assignment_id), s));
    if (!parsed.success) return fail(parsed.error.issues[0].message);
    if (!(await assignments.updateAssignment(db, assignment_id, parsed.data)).ok) fail('Chưa lưu được. Kiểm tra lại class_id rồi thử lại.');
    return assignmentView(await getAssignment(db, assignment_id));
  });

  tool('set_assignment_open', {
    title: 'Đóng hoặc mở lại bài giao', description: 'open = false: đóng ngay, không ai vào làm mới được. open = true: mở ngay và bỏ giờ đóng.',
    input: { assignment_id: Id('bài giao'), open: z.boolean() }, write: true, overwrites: true,
  }, async ({ assignment_id, open }) => {
    await getAssignment(db, assignment_id);
    if (!(await assignments.setAssignmentOpen(db, assignment_id, open))) fail('Chưa lưu được. Hãy thử lại.');
    return assignmentView(await getAssignment(db, assignment_id));
  });

  tool('delete_assignment', {
    title: 'Xoá bài giao', description: 'Xoá vĩnh viễn một bài giao, link của nó và MỌI bài làm, điểm trong đó. Chỉ muốn ngừng nhận bài thì dùng set_assignment_open.',
    input: { assignment_id: Id('bài giao'), confirm_delete_attempts: z.boolean().optional().describe('Bài giao đã có người làm: chỉ đặt true khi người dùng biết các bài làm và điểm sẽ mất.') },
    write: true, overwrites: true,
  }, async ({ assignment_id, confirm_delete_attempts }) => {
    const a = await getAssignment(db, assignment_id);
    const total = (await attemptCounts(db, a.exam_id)).find((c) => c.assignment_id === a.id)?.total ?? 0;
    if (total && !confirm_delete_attempts) fail(`Bài giao này có ${total} bài làm sẽ mất vĩnh viễn. Hãy xác nhận với người dùng rồi gọi lại với confirm_delete_attempts = true.`);
    if (!(await assignments.deleteAssignment(db, a.id))) fail('Chưa xoá được bài giao.');
    return { id: a.id, title: a.title, deleted: true, deleted_attempts: total };
  });

  // ───────────── Lớp

  tool('create_class', {
    title: 'Tạo lớp', description: 'Tạo lớp mới. Thêm học sinh bằng create_accounts.',
    input: { name: z.string().trim().min(1).max(60).describe('Ví dụ "10A1".'), school_year: z.string().max(20).optional().describe('Ví dụ "2026-2027".') }, write: true,
  }, async ({ name, school_year }) => {
    const r = await roster.createClass(db, { name, school_year: school_year ?? null });
    return r.ok ? { id: r.id, name, school_year: school_year ?? null } : fail(r.error);
  });

  tool('update_class', {
    title: 'Đổi tên, lưu trữ lớp', description: 'Đổi tên lớp hoặc cất vào lưu trữ / đưa trở lại.',
    input: { class_id: Id('lớp'), name: z.string().trim().min(1).max(60).optional(), archived: z.boolean().optional() }, write: true, overwrites: true,
  }, async ({ class_id, name, archived }) => {
    if (name === undefined && archived === undefined) fail('Chưa có gì cần sửa.');
    readOne(await db.from('classes').select('id').eq('id', class_id).maybeSingle(), 'lớp');
    if (name !== undefined) { const r = await roster.renameClass(db, class_id, name); if (!r.ok) fail(r.error); }
    if (archived !== undefined && !(await roster.setClassArchived(db, class_id, archived))) fail('Chưa lưu được trạng thái lưu trữ.');
    return { id: class_id, ...(name !== undefined ? { name } : {}), ...(archived !== undefined ? { archived } : {}) };
  });
}

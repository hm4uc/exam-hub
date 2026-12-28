import 'server-only';
import { z } from 'zod';
import * as accounts from '@/features/accounts/service';
import { toAgentQuestion } from '@/domain/exam/agent-input';
import type { QuestionInput } from '@/domain/exam/types';
import { Id, contains, fail, read, readOne, type Kit } from '../kit';

// Công cụ cho tài khoản (học sinh; admin thêm giáo viên) và kết quả làm bài.

const PROFILE = 'id, role, username, full_name, class_id, owner_id, teacher_code, is_locked, must_change_password, created_at';
/** Chủ tài khoản phải luôn vào được web để ngắt kết nối AI, nên AI không đổi được tên đăng nhập/mật khẩu của họ. */
const NOT_SELF = 'Không sửa được chính tài khoản đang kết nối qua AI. Hãy sửa trên web.';
const Role = z.enum(['student', 'teacher']);
const FullName = z.string().trim().min(1).max(80);
const Password = z.string().min(6).max(72);

interface AttemptRow {
  id: string; student_id: string | null; guest_name: string | null; attempt_no: number; started_at: string; submitted_at: string | null;
  score: number | null; score_raw: number | null; score_max: number | null; tab_leaves: number;
}
const ATTEMPT = 'id, student_id, guest_name, attempt_no, started_at, submitted_at, score, score_raw, score_max, tab_leaves';

export function peopleTools({ db, actor, tool }: Kit) {
  const names = async (ids: (string | null)[]) => {
    const unique = [...new Set(ids.filter((x): x is string => !!x))];
    const rows = unique.length ? read(await db.from('profiles').select('id, full_name, username').in('id', unique)) as { id: string; full_name: string; username: string }[] : [];
    return new Map(rows.map((p) => [p.id, p]));
  };
  const attemptView = ({ student_id, guest_name, id, ...t }: AttemptRow, who: Awaited<ReturnType<typeof names>>) => {
    const p = student_id ? who.get(student_id) : undefined;
    return { attempt_id: id, student_id, name: p?.full_name ?? guest_name ?? 'Khách', username: p?.username ?? null, ...t };
  };

  // ───────────── Kết quả

  tool('get_results', {
    title: 'Bảng điểm bài giao', description: 'Mọi lượt làm của một bài giao: tên học sinh, điểm, giờ nộp (null = đang làm), số lần rời trang.',
    input: { assignment_id: Id('bài giao') },
  }, async ({ assignment_id }) => {
    const a = readOne(await db.from('assignments').select('id, title, exam_id, class_id').eq('id', assignment_id).maybeSingle(), 'bài giao');
    const rows = read(await db.from('attempts').select(ATTEMPT).eq('assignment_id', assignment_id).order('started_at')) as AttemptRow[];
    const who = await names(rows.map((r) => r.student_id));
    const scores = rows.filter((r) => r.submitted_at).map((r) => Number(r.score ?? 0));
    return { ...a, submitted: scores.length, average_score: scores.length ? Math.round((scores.reduce((x, y) => x + y, 0) / scores.length) * 100) / 100 : null, attempts: rows.map((r) => attemptView(r, who)) };
  });

  tool('get_attempt', {
    title: 'Xem một bài làm', description: 'Chi tiết một bài làm: từng câu, câu trả lời của học sinh, đáp án đúng, điểm.',
    input: { attempt_id: Id('bài làm') },
  }, async ({ attempt_id }) => {
    const t = readOne(await db.from('attempts').select(`${ATTEMPT}, assignment_id, answers, per_question`).eq('id', attempt_id).maybeSingle(), 'bài làm') as unknown as
      AttemptRow & { assignment_id: string; answers: Record<string, string>; per_question: Record<string, { pts: number; max: number; result: string }> | null };
    const { answers, per_question, assignment_id, ...row } = t;
    const a = readOne(await db.from('assignments').select('exam_id').eq('id', assignment_id).maybeSingle(), 'bài giao');
    const qs = read(await db.from('questions').select('id, position, part, type, stem, choices, answer, solution, points').eq('exam_id', a.exam_id).order('position')) as (QuestionInput & { id: string })[];
    return {
      ...attemptView(row, await names([row.student_id])), assignment_id,
      questions: qs.map((q) => {
        const { answer, ...rest } = toAgentQuestion(q), s = per_question?.[q.id];
        return { question_id: q.id, position: q.position, ...rest, student_answer: answers?.[q.id] ?? null, correct_answer: answer, result: s?.result ?? null, earned: s?.pts ?? null, max: s?.max ?? null };
      }),
    };
  });

  tool('delete_attempt', {
    title: 'Xoá bài làm', description: 'Xoá vĩnh viễn một bài làm và điểm của nó; học sinh làm lại được nếu bài giao còn mở.',
    input: { attempt_id: Id('bài làm') }, write: true, overwrites: true,
  }, async ({ attempt_id }) => {
    const t = await accounts.deleteAttempt(db, attempt_id);
    if (!t) return fail('Không tìm thấy bài làm.');
    if (t === 'failed') return fail('Chưa xoá được bài làm.');
    return { id: attempt_id, assignment_id: t.assignment_id, deleted: true };
  });

  // ───────────── Tài khoản

  const admin = actor.role === 'admin';
  // Trường chỉ admin mới có; với giáo viên schema không khai nên giá trị là undefined.
  const roleField = (admin ? { role: Role.default('student') } : {}) as { role: z.ZodDefault<typeof Role> };
  const newRole = (admin ? { role: Role.optional() } : {}) as { role: z.ZodOptional<typeof Role> };
  const codeField = (admin ? { teacher_code: z.string().max(12).optional().describe('Bắt buộc với giáo viên: 2–12 chữ/số, là tiền tố tên đăng nhập của học sinh.') } : {}) as { teacher_code: z.ZodOptional<z.ZodString> };

  tool('list_accounts', {
    title: 'Danh sách tài khoản', description: admin ? 'Liệt kê học sinh hoặc giáo viên toàn hệ thống. owner_id là giáo viên phụ trách học sinh.' : 'Liệt kê học sinh của giáo viên.',
    input: {
      ...roleField, class_id: Id('lớp').nullable().optional().describe('Lọc theo lớp; null = học sinh chưa xếp lớp.'),
      search: z.string().max(80).optional().describe('Lọc theo họ tên.'), limit: z.int().min(1).max(200).default(50),
    },
  }, async (args) => {
    let q = db.from('profiles').select(PROFILE).eq('role', args.role ?? 'student').order('full_name').limit(args.limit);
    if (args.class_id === null) q = q.is('class_id', null);
    else if (args.class_id) q = q.eq('class_id', args.class_id);
    if (args.search?.trim()) q = q.ilike('full_name', contains(args.search));
    return { accounts: read(await q) };
  });

  tool('create_accounts', {
    title: 'Tạo tài khoản',
    description: `Tạo 1–40 tài khoản ${admin ? 'học sinh hoặc giáo viên' : 'học sinh'}. Tên đăng nhập học sinh được tự thêm tiền tố mã giáo viên. Bỏ trống password thì hệ thống tạo mật khẩu tạm và trả về MỘT LẦN: hãy đưa lại đầy đủ cho người dùng. Kết quả báo riêng từng tài khoản.`,
    input: {
      accounts: z.array(z.object({
        full_name: FullName, username: z.string().max(30).describe('Chữ không dấu, số, dấu chấm, gạch dưới; ví dụ "an.nguyen".'),
        class_id: Id('lớp').optional(), password: Password.optional(), ...roleField,
        ...codeField,
      })).min(1).max(40),
    }, write: true,
  }, async ({ accounts: list }) => {
    const results = [];
    for (const a of list) {
      const r = await accounts.createAccount(actor, { full_name: a.full_name, username: a.username, role: a.role ?? 'student', class_id: a.class_id ?? '', password: a.password ?? '', teacher_code: a.teacher_code ?? '' });
      results.push(r.ok ? { ok: true, id: r.id, username: r.username, full_name: a.full_name, ...(r.password ? { temporary_password: r.password } : {}) } : { ok: false, username: a.username, error: r.error });
    }
    return { created: results.filter((r) => r.ok).length, failed: results.filter((r) => !r.ok).length, results };
  });

  tool('update_account', {
    title: 'Sửa tài khoản', description: `Đổi họ tên, tên đăng nhập, lớp${admin ? ', vai trò' : ''}. Chỉ gửi trường cần đổi.`,
    input: {
      account_id: Id('tài khoản'), full_name: FullName.optional(), username: z.string().max(30).optional(), class_id: Id('lớp').nullable().optional().describe('null = bỏ khỏi lớp.'),
      ...newRole,
    }, write: true, overwrites: true,
  }, async (args) => {
    if (args.account_id === actor.id) return fail(NOT_SELF);
    const cur = readOne(await db.from('profiles').select(PROFILE).eq('id', args.account_id).maybeSingle(), 'tài khoản');
    const r = await accounts.updateAccount(actor, cur.id, {
      full_name: args.full_name ?? cur.full_name, username: args.username ?? cur.username,
      role: args.role ?? (cur.role === 'student' ? 'student' : 'teacher'),
      class_id: (args.class_id === undefined ? cur.class_id : args.class_id) ?? '',
    });
    if (!r.ok) return fail(r.error);
    return readOne(await db.from('profiles').select(PROFILE).eq('id', cur.id).maybeSingle(), 'tài khoản');
  });

  tool('set_password', {
    title: 'Đặt lại mật khẩu', description: 'Đặt mật khẩu mới và đăng xuất tài khoản đó khỏi mọi máy. Bỏ trống password thì tạo mật khẩu tạm, trả về một lần. Không dùng được cho chính tài khoản đang kết nối.',
    input: { account_id: Id('tài khoản'), password: Password.optional(), must_change: z.boolean().default(true).describe('Bắt đổi mật khẩu ở lần đăng nhập tới.') }, write: true, overwrites: true,
  }, async ({ account_id, password, must_change }) => {
    if (account_id === actor.id) return fail(NOT_SELF);
    const r = await accounts.setPassword(db, actor, account_id, password ?? '', must_change);
    return r.ok ? { id: account_id, username: r.username, ...(r.password ? { temporary_password: r.password } : {}) } : fail(r.error);
  });

  tool('set_account_locked', {
    title: 'Khoá, mở khoá tài khoản', description: 'locked = true: khoá và đăng xuất khỏi mọi máy. locked = false: mở khoá.',
    input: { account_id: Id('tài khoản'), locked: z.boolean() }, write: true, overwrites: true,
  }, async ({ account_id, locked }) => {
    const r = await accounts.setLocked(db, actor, account_id, locked);
    return r.ok ? { id: account_id, username: r.username, locked } : fail(r.error);
  });

  tool('delete_account', {
    title: 'Xoá tài khoản', description: `Xoá vĩnh viễn tài khoản cùng mọi bài làm của học sinh đó.${admin ? ' Xoá giáo viên sẽ xoá luôn toàn bộ đề, lớp, bài giao và học sinh của họ.' : ''}`,
    input: { account_id: Id('tài khoản'), confirm_username: z.string().max(30).describe('Tên đăng nhập của tài khoản cần xoá, để chắc chắn xoá đúng người.') }, write: true, overwrites: true,
  }, async ({ account_id, confirm_username }) => {
    const cur = readOne(await db.from('profiles').select('username').eq('id', account_id).maybeSingle(), 'tài khoản');
    if (cur.username !== confirm_username.trim().toLowerCase()) return fail(`confirm_username không khớp: tài khoản này là "${cur.username}".`);
    const r = await accounts.deleteAccount(actor, account_id);
    return r.ok ? { id: account_id, username: cur.username, deleted: true } : fail(r.error);
  });
}

// Gọi công cụ MCP qua đúng route HTTP, dữ liệu chạy trên migration + RLS thật (PGlite).
import type { PGlite } from '@electric-sql/pglite';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { createTestDb } from '../../../supabase/tests/pglite';
import { pgClient, type Claims } from './pg-client.fixture';

let db: PGlite;
const tokens: Record<string, Claims> = {};
const revoked = new Set<string>();
const trace = vi.fn<(e: { event: string; meta?: Record<string, unknown> }) => Promise<void>>(async () => {});

vi.mock('server-only', () => ({}));
vi.mock('@/server/trace', () => ({ recordTrace: (e: never) => trace(e) }));
vi.mock('@/server/rate-limit', () => ({ rateLimit: async () => true }));
const authCalls = vi.fn();
vi.mock('@/server/supabase/admin', () => ({
  supabaseAdmin: () => ({
    ...pgClient(db, null),
    auth: { admin: {
      createUser: async (u: { user_metadata: object }) => {
        try { return { data: { user: (await db.query<{ id: string }>('insert into auth.users (raw_user_meta_data) values ($1) returning id', [JSON.stringify(u.user_metadata)])).rows[0] }, error: null }; }
        catch (e) { return { data: { user: null }, error: e }; }
      },
      updateUserById: async (id: string, patch: object) => { authCalls(id, patch); return { error: null }; },
      deleteUser: async (id: string) => { await db.query('delete from auth.users where id = $1', [id]); return { error: null }; },
    } },
  }),
}));
vi.mock('@/server/supabase/token', () => ({
  supabaseWithToken: (t: string) => pgClient(db, tokens[t]),
  supabaseVerifier: () => ({ auth: {
    getClaims: async (t: string) => (tokens[t] ? { data: { claims: { ...tokens[t], exp: Date.now() / 1000 + 600 } }, error: null } : { data: null, error: { message: 'bad' } }),
    getUser: async (t: string) => ({ error: revoked.has(t) ? { status: 403, message: 'session_not_found' } : null }),
  } }),
}));

const { POST } = await import('@/app/api/mcp/route');

async function rpc(token: string | null, method: string, params: object = {}) {
  const res = await POST(new Request('https://exam.test/api/mcp', {
    method: 'POST',
    headers: { host: 'exam.test', 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'mcp-protocol-version': '2025-06-18', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  }));
  const text = await res.text();
  const data = text.match(/^data: (.*)$/m)?.[1] ?? text;
  return { status: res.status, headers: res.headers, body: data ? JSON.parse(data) : null };
}
async function call(token: string, name: string, args: object = {}) {
  const { body } = await rpc(token, 'tools/call', { name, arguments: args });
  if (!body.result) throw new Error(JSON.stringify(body));
  const text: string = body.result.content[0].text;
  return { error: body.result.isError ? text : null, data: body.result.isError ? null : JSON.parse(text) };
}

async function mkUser(username: string, role: string, owner = '') {
  const { rows } = await db.query<{ id: string }>(`insert into auth.users (raw_user_meta_data) values ($1) returning id`, [JSON.stringify({ username, full_name: username, owner_id: owner })]);
  await db.query(`update public.profiles set role = $2 where id = $1`, [rows[0].id, role]);
  tokens[username] = { sub: rows[0].id, client_id: 'client-1' };
  return rows[0].id;
}

const QUESTIONS = [
  { type: 'mcq', stem: 'Tính \\(\\frac{1}{2}+\\frac{1}{2}\\)', choices: ['1', '2', '3', '4'], answer: 'A', solution: 'Bằng 1' },
  { type: 'tf', stem: 'Xét', choices: ['x', 'y', 'z', 't'], answer: 'ĐSSĐ' },
  { type: 'short', stem: 'Tính', answer: '0,5|1/2' },
];
const MISSING = '00000000-0000-4000-8000-000000000000';
let hs: string;

beforeAll(async () => {
  db = await createTestDb();
  const gva = await mkUser('gva', 'teacher');
  await mkUser('gvb', 'teacher');
  await mkUser('sep', 'admin');
  hs = await mkUser('hs.an', 'student', gva);
  tokens.web = { sub: gva }; // phiên đăng nhập trên web: không có client_id
});

describe('xác thực', () => {
  it('chưa có token: 401 kèm địa chỉ metadata để ứng dụng AI tự tìm nơi xin quyền', async () => {
    const r = await rpc(null, 'tools/list');
    expect(r.status).toBe(401);
    expect(r.headers.get('www-authenticate')).toContain('resource_metadata="https://exam.test/.well-known/oauth-protected-resource/api/mcp"');
  });
  it('từ chối token sai, token phiên web, token đã ngắt và học sinh', async () => {
    expect((await rpc('sai', 'tools/list')).status).toBe(401);
    expect((await rpc('web', 'tools/list')).status).toBe(401);
    revoked.add('gvb');
    expect((await rpc('gvb', 'tools/list')).status).toBe(401);
    revoked.clear();
    expect((await rpc('hs.an', 'tools/list')).status).toBe(403);
  });
  it('khởi tạo; admin có thêm công cụ quản trị, giáo viên thì không', async () => {
    const init = await rpc('gva', 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } });
    expect(init.body.result.serverInfo.name).toBe('exam-hub');
    expect(init.body.result.instructions).toMatch(/Không bịa đáp án/);
    const names = async (who: string) => (await rpc(who, 'tools/list')).body.result.tools.map((x: { name: string }) => x.name) as string[];
    const teacher = await names('gva'), admin = await names('sep');
    expect(teacher).toHaveLength(25);
    expect(admin.filter((n) => !teacher.includes(n))).toEqual(['list_invites', 'create_invite', 'delete_invite', 'read_logs', 'purge_logs']);
    expect((await rpc('gva', 'tools/call', { name: 'read_logs', arguments: {} })).body.result?.isError ?? true).toBe(true);
  });
});

describe('đăng bài và cấu hình', () => {
  let exam: string, asg: string, lop: string;

  it('tạo đề nháp, thêm câu, đọc lại', async () => {
    const c = await call('gva', 'create_exam', { title: 'Đề 100%', questions: QUESTIONS });
    expect(c.error).toBeNull();
    exam = c.data.exam_id;
    expect(c.data).toMatchObject({ status: 'draft', question_count: 3, review_url: `https://exam.test/gv/de/${exam}` });
    expect((await call('gva', 'add_questions', { exam_id: exam, questions: [QUESTIONS[0]] })).data.question_count).toBe(4);
    const g = (await call('gva', 'get_exam', { exam_id: exam })).data;
    expect(g).toMatchObject({ status: 'draft', total_points: 10, assignments: [] });
    expect(g.questions.map((q: any) => [q.position, q.part, q.answer])).toEqual([[1, 'I', 'A'], [2, 'II', 'ĐSSĐ'], [3, 'III', '0,5|1/2'], [4, 'I', 'A']]);
    expect((await call('gva', 'list_exams', { search: '100%' })).data.exams[0]).toMatchObject({ id: exam, question_count: 4 });
    expect((await call('gva', 'list_exams', { search: '1%0' })).data.exams).toHaveLength(0);
    expect(trace).toHaveBeenCalledWith(expect.objectContaining({ event: 'mcp_write', meta: { tool: 'create_exam', client_id: 'client-1', id: exam } }));
  });

  it('đề có lỗi thì không lưu gì', async () => {
    const r = await call('gva', 'create_exam', { title: 'Hỏng', questions: [{ ...QUESTIONS[0], answer: 'E' }, { ...QUESTIONS[2], answer: 'x' }] });
    expect(r.error).toMatch(/Câu 1: .*\n- Câu 2: /);
    expect((await call('gva', 'list_exams', { search: 'Hỏng' })).data.exams).toHaveLength(0);
  });

  it('phát hành, giao lớp, đổi cấu hình, đóng/mở', async () => {
    lop = (await call('gva', 'create_class', { name: '10A1', school_year: '2026-2027' })).data.id;
    expect((await call('gva', 'create_class', { name: '10A1', school_year: '2026-2027' })).error).toMatch(/trùng tên/);
    const p = (await call('gva', 'publish_exam', { exam_id: exam, duration_minutes: 90, access_password: 'abc' })).data;
    asg = p.id;
    expect(p).toMatchObject({ title: 'Đề 100%', state: 'open', duration_minutes: 90, result_mode: 'score', class_id: null, has_password: true });
    expect(p.student_link).toMatch(/^https:\/\/exam\.test\/[a-z2-9]{6}$/);
    expect(JSON.stringify(p)).not.toContain('"abc"');
    expect((await call('gva', 'get_exam', { exam_id: exam })).data.status).toBe('published');

    const u = (await call('gva', 'update_assignment', { assignment_id: asg, class_id: lop, restrict_to_class: true, closes_at: '2099-01-01T07:00:00+07:00' })).data;
    expect(u).toMatchObject({ class_id: lop, restrict_to_class: true, duration_minutes: 90, has_password: true, student_link: p.student_link });
    expect(new Date(u.closes_at).toISOString()).toBe('2099-01-01T00:00:00.000Z');
    expect((await call('gva', 'update_assignment', { assignment_id: asg, closes_at: '2000-01-01T00:00:00Z' })).error).toMatch(/Giờ đóng phải sau/);
    expect((await call('gva', 'update_assignment', { assignment_id: asg, access_password: null, restrict_to_class: false })).data.has_password).toBe(false);
    expect((await call('gva', 'set_assignment_open', { assignment_id: asg, open: false })).data.state).toBe('closed');
    expect((await call('gva', 'set_assignment_open', { assignment_id: asg, open: true })).data).toMatchObject({ state: 'open', closes_at: null });
    expect((await call('gva', 'update_class', { class_id: lop, name: '10A2', archived: true })).data).toMatchObject({ name: '10A2', archived: true });
    expect((await call('gva', 'list_classes')).data.classes).toHaveLength(0);
  });

  it('đã có bài nộp: đổi đáp án/thang điểm phải được đồng ý, sửa chữ thì không', async () => {
    const q = (await call('gva', 'get_exam', { exam_id: exam })).data.questions[0].question_id;
    await db.query(`insert into public.attempts (assignment_id, student_id, attempt_no, deadline_at, submitted_at, question_order, answers)
      values ($1, $2, 1, now(), now(), array[$3::uuid], $4)`, [asg, hs, q, JSON.stringify({ [q]: 'B' })]);
    expect((await call('gva', 'list_assignments', { exam_id: exam })).data.assignments[0]).toMatchObject({ attempts: 1, submitted: 1 });
    expect((await call('gva', 'update_question', { question_id: q, answer: 'B' })).error).toMatch(/1 bài nộp.*confirm_regrade/);
    expect((await call('gva', 'update_exam', { exam_id: exam, scoring: { mcq: 1 } })).error).toMatch(/confirm_regrade/);
    expect((await call('gva', 'update_question', { question_id: q, choices: ['1', '2'] })).error).toMatch(/không đổi dạng câu/);
    expect((await call('gva', 'add_questions', { exam_id: exam, questions: [QUESTIONS[0]] })).error).toMatch(/đã có học sinh làm/);
    expect((await call('gva', 'update_question', { question_id: q, stem: 'Tính \\(1\\)' })).data.regraded_submissions).toBe(0);
    expect((await call('gva', 'update_question', { question_id: q, answer: 'B', confirm_regrade: true })).data.regraded_submissions).toBe(1);
    const { rows } = await db.query<{ score_raw: string }>(`select score_raw from public.attempts where assignment_id = $1`, [asg]);
    expect(Number(rows[0].score_raw)).toBeGreaterThan(0);
  });

  it('giáo viên khác không thấy, không sửa, không xoá được', async () => {
    const no = /Không tìm thấy/;
    expect((await call('gvb', 'list_exams')).data.exams).toHaveLength(0);
    expect((await call('gvb', 'list_assignments')).data.assignments).toHaveLength(0);
    expect((await call('gvb', 'list_accounts')).data.accounts).toHaveLength(0);
    for (const [name, args] of [
      ['get_exam', { exam_id: exam }], ['update_exam', { exam_id: exam, title: 'x' }], ['add_questions', { exam_id: exam, questions: [QUESTIONS[0]] }], ['delete_exam', { exam_id: exam }],
      ['set_assignment_open', { assignment_id: asg, open: false }], ['delete_assignment', { assignment_id: asg, confirm_delete_attempts: true }], ['get_results', { assignment_id: asg }],
      ['update_account', { account_id: hs, full_name: 'x' }], ['set_password', { account_id: hs }], ['set_account_locked', { account_id: hs, locked: true }], ['delete_account', { account_id: hs, confirm_username: 'hs.an' }],
    ] as const) expect((await call('gvb', name, args)).error, name).toMatch(no);
    const own = (await call('gvb', 'create_exam', { title: 'B', questions: [QUESTIONS[0]] })).data.exam_id;
    expect((await call('gvb', 'publish_exam', { exam_id: own, class_id: lop })).error).toMatch(/class_id/);
    expect((await call('gva', 'publish_exam', { exam_id: MISSING })).error).toMatch(/Không tìm thấy đề/);
  });

  it('bảng điểm, chi tiết bài làm, xoá bài làm và bài giao', async () => {
    const r = (await call('gva', 'get_results', { assignment_id: asg })).data;
    expect(r).toMatchObject({ submitted: 1, attempts: [{ name: 'hs.an', username: 'hs.an', student_id: hs }] });
    const one = (await call('gva', 'get_attempt', { attempt_id: r.attempts[0].attempt_id })).data;
    expect(one.questions[0]).toMatchObject({ position: 1, student_answer: 'B', correct_answer: 'B', result: 'right' });
    expect((await call('gva', 'delete_exam', { exam_id: exam })).error).toMatch(/1 bài làm/);
    expect((await call('gva', 'delete_assignment', { assignment_id: asg })).error).toMatch(/confirm_delete_attempts/);
    expect((await call('gva', 'delete_attempt', { attempt_id: r.attempts[0].attempt_id })).data.deleted).toBe(true);
    const last = (await call('gva', 'get_exam', { exam_id: exam })).data.questions[3].question_id;
    expect((await call('gva', 'delete_question', { question_id: last })).data.exam_id).toBe(exam);
    expect((await call('gva', 'get_exam', { exam_id: exam })).data).toMatchObject({ total_points: 10, questions: { length: 3 } });
  });

  it('admin thao tác được trên dữ liệu của giáo viên; bài giao vẫn thuộc giáo viên đó', async () => {
    expect((await call('sep', 'list_exams')).data.exams.length).toBeGreaterThan(1);
    const p = (await call('sep', 'publish_exam', { exam_id: exam, class_id: lop })).data;
    expect((await call('gva', 'list_assignments', { exam_id: exam })).data.assignments.map((a: any) => a.id)).toContain(p.id);
    expect((await call('sep', 'delete_assignment', { assignment_id: p.id })).data.deleted).toBe(true);
    expect((await call('sep', 'delete_exam', { exam_id: exam })).data.deleted).toBe(true);
    expect((await call('gva', 'get_exam', { exam_id: exam })).error).toMatch(/Không tìm thấy/);
  });
});

describe('tài khoản và quản trị', () => {
  it('giáo viên quản lý học sinh của mình, không tạo được giáo viên', async () => {
    await db.query("update public.profiles set teacher_code = 'gva' where username = 'gva'");
    trace.mockClear();
    const r = (await call('gva', 'create_accounts', { accounts: [
      { full_name: 'Lê Bình', username: 'binh' }, { full_name: 'Trùng', username: 'binh' }, { full_name: 'Lén', username: 'len', role: 'teacher', teacher_code: 'len', password: 'matkhau1' },
    ] })).data;
    expect(r).toMatchObject({ created: 2, failed: 1, results: [{ ok: true, username: 'gva.binh' }, { ok: false, error: expect.stringMatching(/đã có người dùng/) }, { ok: true, username: 'gva.len' }] });
    expect(r.results[0].temporary_password).toHaveLength(8);
    expect(JSON.stringify(trace.mock.calls)).not.toContain(r.results[0].temporary_password);
    const id = r.results[0].id;
    expect((await call('gva', 'list_accounts', { search: 'Lén' })).data.accounts[0]).toMatchObject({ role: 'student' });

    expect((await call('gva', 'update_account', { account_id: id, full_name: 'Lê Văn Bình' })).data).toMatchObject({ full_name: 'Lê Văn Bình', username: 'gva.binh' });
    expect((await call('gva', 'set_account_locked', { account_id: id, locked: true })).data.locked).toBe(true);
    expect((await call('gva', 'set_password', { account_id: id })).data.temporary_password).toHaveLength(8);
    expect((await call('gva', 'delete_account', { account_id: id, confirm_username: 'gva.nham' })).error).toMatch(/không khớp/);
    expect((await call('gva', 'delete_account', { account_id: id, confirm_username: 'gva.binh' })).data.deleted).toBe(true);
    expect((await call('gva', 'list_accounts', { search: 'Bình' })).data.accounts).toHaveLength(0);
  });

  it('admin tạo giáo viên, mã mời, đọc nhật ký; không động được vào chính tài khoản đang kết nối', async () => {
    const t = (await call('sep', 'create_accounts', { accounts: [{ full_name: 'Thầy C', username: 'gvc', role: 'teacher', teacher_code: 'gvc' }] })).data.results[0];
    expect(t).toMatchObject({ ok: true, username: 'gvc' });
    expect((await call('sep', 'list_accounts', { role: 'teacher' })).data.accounts.map((a: any) => a.username)).toEqual(expect.arrayContaining(['gva', 'gvb', 'gvc']));
    const inv = (await call('sep', 'create_invite', { note: 'thử' })).data;
    expect(inv.link).toBe(`https://exam.test/dang-ky-giao-vien?ma=${inv.code}`);
    expect((await call('sep', 'list_invites')).data.invites).toHaveLength(1);
    expect((await call('sep', 'delete_invite', { code: inv.code })).data.deleted).toBe(true);
    await db.query("insert into public.trace_events (category, event, created_at) values ('admin', 'cu', now() - interval '20 days'), ('admin', 'moi', now())");
    expect((await call('sep', 'read_logs')).data.events.map((e: any) => e.event)).toEqual(['moi']);
    expect((await call('sep', 'purge_logs', { older_than_days: 7 })).data.deleted).toBe(1);

    const me = tokens.sep.sub;
    authCalls.mockClear();
    for (const [name, args] of [['set_password', {}], ['update_account', { username: 'khac' }], ['set_account_locked', { locked: true }], ['delete_account', { confirm_username: 'sep' }]] as const)
      expect((await call('sep', name, { account_id: me, ...args })).error, name).toMatch(/chính tài khoản|tự khoá|tự xoá/);
    expect(authCalls).not.toHaveBeenCalled();
  });
});

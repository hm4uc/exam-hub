import type { Metadata } from 'next';
import { Alert } from '@/components/ui';
import { ConsentButtons, ConsentRedirect } from '@/features/mcp/consent';
import { requireTeacher } from '@/server/auth';
import { supabaseServer } from '@/server/supabase/server';

export const metadata: Metadata = { title: 'Kết nối AI', robots: { index: false } };

// Supabase Auth chuyển trình duyệt tới đây (site_url + oauth_server_authorization_path) khi một ứng dụng AI xin quyền.
export default async function ConsentPage({ searchParams }: { searchParams: Promise<{ authorization_id?: string }> }) {
  const me = await requireTeacher();
  const { authorization_id: id } = await searchParams;
  const { data } = id ? await (await supabaseServer()).auth.oauth.getAuthorizationDetails(id) : { data: null };
  if (!id || !data) return <Alert>Yêu cầu kết nối không hợp lệ hoặc đã hết hạn. Hãy kết nối lại từ ứng dụng AI.</Alert>;
  if (!('authorization_id' in data)) return <ConsentRedirect url={data.redirect_url} />;

  return (
    <>
      <h1 className="text-xl font-bold">Cho phép “{data.client.name}” dùng Exam Hub?</h1>
      <p className="mt-1 text-sm text-muted">Đang đăng nhập: {me.full_name} ({me.username}).</p>
      <div className="mt-5 grid gap-4 text-sm">
        <div>
          <p className="font-semibold">Ứng dụng này có toàn quyền như chính bạn</p>
          <ul className="mt-1 list-disc pl-5 text-muted">
            <li>Tạo, sửa, <b className="text-ink">xoá</b> đề, lớp, bài giao; tự phát hành link làm bài</li>
            <li>Xem tên học sinh, bài làm và điểm; xoá bài làm</li>
            <li>Tạo, sửa, khoá, xoá tài khoản {me.role === 'admin' ? 'học sinh và giáo viên' : 'học sinh'}, đặt lại mật khẩu</li>
            {me.role === 'admin' && <li><b className="text-ink">Bạn là quản trị viên:</b> quyền này áp dụng cho dữ liệu của mọi giáo viên, mã mời và nhật ký hệ thống</li>}
          </ul>
          <p className="mt-2 text-muted">Dữ liệu ứng dụng đọc được sẽ gửi tới nhà cung cấp AI đó. Ngắt kết nối bất cứ lúc nào ở mục Kết nối AI.</p>
        </div>
        <p className="rounded-lg bg-warn-soft px-3 py-2.5 text-warn">
          Tên ứng dụng do bên kết nối tự khai. Chỉ bấm Cho phép nếu chính bạn vừa bắt đầu kết nối. Sau khi đồng ý, bạn được chuyển về: <b className="break-all">{data.redirect_uri}</b>
        </p>
      </div>
      <ConsentButtons authorizationId={id} />
    </>
  );
}

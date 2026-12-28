import type { Metadata } from 'next';
import { headers } from 'next/headers';
import { Alert, Empty, PageTitle } from '@/components/ui';
import { CopyField, DisconnectButton } from '@/features/mcp/connect';
import { fmtDateTime } from '@/lib/format';
import { MCP_PATH, publicOrigin } from '@/server/origin';
import { supabaseServer } from '@/server/supabase/server';

export const metadata: Metadata = { title: 'Kết nối AI' };

export default async function ConnectAiPage() {
  const url = `${publicOrigin(await headers())}${MCP_PATH}`;
  const { data: grants, error } = await (await supabaseServer()).auth.oauth.listGrants();
  return (
    <div className="mx-auto max-w-3xl">
      <PageTitle title="Kết nối AI" />
      <p className="mb-5 text-sm text-muted">
        Cho ChatGPT, Claude hoặc trợ lý AI khác hỗ trợ MCP đăng đề, giao bài, quản lý lớp, học sinh và xem kết quả thay bạn. AI có toàn quyền như tài khoản của bạn, kể cả xoá; chỉ kết nối ứng dụng bạn tin tưởng.
      </p>
      {error && <Alert className="mb-5">Chưa đọc được danh sách kết nối. Tính năng có thể chưa được bật trên máy chủ.</Alert>}

      <section className="rounded-xl border border-line bg-surface p-4">
        <h2 className="mb-2 font-semibold">Địa chỉ máy chủ MCP</h2>
        <CopyField value={url} label="Địa chỉ máy chủ MCP" />
        <ul className="mt-4 grid gap-2 text-sm text-muted">
          <li><b className="text-ink">Claude, ChatGPT:</b> trong phần cài đặt kết nối (Connectors), thêm kết nối tuỳ chỉnh rồi dán địa chỉ trên.</li>
          <li><b className="text-ink">Claude Code:</b> <code className="break-all">claude mcp add --transport http exam-hub {url}</code>, rồi gõ /mcp để đăng nhập.</li>
          <li><b className="text-ink">Ứng dụng khác:</b> thêm máy chủ MCP kiểu HTTP với địa chỉ trên và chọn đăng nhập OAuth.</li>
        </ul>
        <p className="mt-3 text-sm text-muted">Lần đầu, trình duyệt sẽ mở Exam Hub để bạn đăng nhập và bấm Cho phép. Không cần đưa mật khẩu cho AI.</p>
      </section>

      <section className="mt-6">
        <h2 className="mb-3 text-base font-semibold">Đang kết nối</h2>
        {!grants?.length ? <Empty title="Chưa có AI nào được kết nối" /> : (
          <ul className="divide-y divide-line overflow-hidden rounded-xl border border-line bg-surface shadow-card">
            {grants.map((g) => (
              <li key={g.client.id} className="flex items-center gap-3 px-4 py-3">
                <div className="min-w-0 flex-1">
                  <p className="truncate font-medium">{g.client.name}</p>
                  <p className="num text-sm text-muted">Cho phép lúc {fmtDateTime(g.granted_at)}</p>
                </div>
                <DisconnectButton clientId={g.client.id} name={g.client.name} />
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

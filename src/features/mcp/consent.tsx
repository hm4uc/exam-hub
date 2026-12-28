'use client';
import { useEffect, useState } from 'react';
import { Alert, Button } from '@/components/ui';
import { supabaseBrowser } from '@/server/supabase/client';

/** Địa chỉ quay về do ứng dụng AI tự khai (https, http://localhost, cursor://…): chặn loại chạy được mã trong trang. */
function leaveTo(url: string): boolean {
  let protocol = '';
  try { protocol = new URL(url).protocol; } catch { return false; }
  if (['javascript:', 'data:', 'blob:', 'vbscript:', 'file:'].includes(protocol)) return false;
  window.location.assign(url);
  return true;
}

/** Đã đồng ý từ trước: quay thẳng về ứng dụng AI. */
export function ConsentRedirect({ url }: { url: string }) {
  useEffect(() => { leaveTo(url); }, [url]);
  return <p className="text-sm text-muted">Đang quay lại ứng dụng AI…</p>;
}

export function ConsentButtons({ authorizationId }: { authorizationId: string }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function decide(approve: boolean) {
    setBusy(true); setError('');
    const oauth = supabaseBrowser().auth.oauth, opts = { skipBrowserRedirect: true };
    const { data, error } = approve ? await oauth.approveAuthorization(authorizationId, opts) : await oauth.denyAuthorization(authorizationId, opts);
    if (error || !data || !leaveTo(data.redirect_url)) {
      setError('Chưa hoàn tất được. Yêu cầu có thể đã hết hạn; hãy kết nối lại từ ứng dụng AI.');
      setBusy(false);
    }
  }
  return (
    <div className="mt-5 grid gap-3">
      {error && <Alert>{error}</Alert>}
      <div className="grid gap-2 sm:grid-cols-2">
        <Button variant="secondary" onClick={() => decide(false)} disabled={busy} className="min-h-11">Từ chối</Button>
        <Button onClick={() => decide(true)} disabled={busy} className="min-h-11">Cho phép</Button>
      </div>
    </div>
  );
}

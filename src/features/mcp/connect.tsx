'use client';
import { Check, Copy } from 'lucide-react';
import { useState, useTransition } from 'react';
import { Button, inputClass } from '@/components/ui';
import { disconnectAi } from './actions';

export function CopyField({ value, label }: { value: string; label: string }) {
  const [done, setDone] = useState(false);
  return (
    <div className="flex gap-2">
      <input readOnly value={value} aria-label={label} onFocus={(e) => e.currentTarget.select()} className={`${inputClass} min-w-0 flex-1`} />
      <Button type="button" variant="secondary" className="min-h-11 shrink-0"
        onClick={async () => { try { await navigator.clipboard.writeText(value); setDone(true); setTimeout(() => setDone(false), 1500); } catch { /* người dùng tự bôi đen để chép */ } }}>
        {done ? <Check className="h-4 w-4" aria-hidden /> : <Copy className="h-4 w-4" aria-hidden />}{done ? 'Đã chép' : 'Chép'}
      </Button>
    </div>
  );
}

export function DisconnectButton({ clientId, name }: { clientId: string; name: string }) {
  const [pending, start] = useTransition();
  const [failed, setFailed] = useState(false);
  return (
    <div className="text-right">
      <Button type="button" variant="danger" disabled={pending} aria-label={`Ngắt kết nối ${name}`} className="min-h-10"
        onClick={() => start(async () => { setFailed(!(await disconnectAi(clientId)).ok); })}>
        {pending ? 'Đang ngắt…' : 'Ngắt kết nối'}
      </Button>
      {failed && <p role="alert" className="mt-1 text-sm text-pen">Chưa ngắt được. Hãy thử lại.</p>}
    </div>
  );
}

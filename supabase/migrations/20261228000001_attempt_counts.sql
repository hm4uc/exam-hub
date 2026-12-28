-- Số lượt làm theo Bài giao mà người gọi quản lý. Máy chủ MCP dùng để biết đề/bài giao đã có người làm chưa
-- trước khi sửa đáp án, thêm câu hoặc xoá, mà không phải tải từng Bài làm.
create or replace function public.attempt_counts(p_exam uuid default null)
returns table (assignment_id uuid, total int, submitted int)
language sql stable security definer set search_path = '' as $$
  select a.id, count(t.id)::int, count(t.submitted_at)::int
  from public.assignments a left join public.attempts t on t.assignment_id = a.id
  where public.can_manage(a.owner_id) and (p_exam is null or a.exam_id = p_exam)
  group by a.id
$$;
revoke execute on function public.attempt_counts(uuid) from public, anon;
grant execute on function public.attempt_counts(uuid) to authenticated;

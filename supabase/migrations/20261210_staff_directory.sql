-- Contacts list for every signed-in staff member: only name, phone, photo and manager flag of ACTIVE people
create or replace function public.staff_directory()
returns table (id uuid, full_name text, phone text, avatar_path text, is_manager boolean)
language sql stable security definer set search_path = public as $$
  select p.id, p.full_name, p.phone, p.avatar_path, (p.role = 'admin') as is_manager
  from public.profiles p
  where auth.uid() is not null
    and exists (select 1 from public.profiles me where me.id = auth.uid() and me.status = 'active')
    and p.status = 'active'
  order by p.full_name;
$$;
revoke all on function public.staff_directory() from public, anon;
grant execute on function public.staff_directory() to authenticated;

-- Staff photos: profiles.avatar_path → private "avatars" bucket (signed URLs in the app)
alter table public.profiles add column if not exists avatar_path text;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('avatars', 'avatars', false, 5242880, array['image/jpeg','image/png','image/webp'])
on conflict (id) do nothing;

create policy "avatars_read" on storage.objects for select to authenticated using (bucket_id = 'avatars');
create policy "avatars_insert" on storage.objects for insert to authenticated with check (bucket_id = 'avatars' and public.is_admin() and public.has_perm('employees'));
create policy "avatars_update" on storage.objects for update to authenticated using (bucket_id = 'avatars' and public.is_admin() and public.has_perm('employees'));
create policy "avatars_delete" on storage.objects for delete to authenticated using (bucket_id = 'avatars' and public.is_admin() and public.has_perm('employees'));

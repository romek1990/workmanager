-- Gmail invoice intake: source/email fields + allocation number, and a Vault secret the Gmail Apps Script sends.
alter table public.invoices
  add column if not exists source text not null default 'upload',
  add column if not exists email_from text,
  add column if not exists email_subject text,
  add column if not exists email_message_id text,
  add column if not exists allocation_number text;

create unique index if not exists invoices_email_attachment_uniq
  on public.invoices (email_message_id, file_name) where email_message_id is not null;

do $$ begin
  if not exists (select 1 from vault.secrets where name = 'invoice_intake_secret') then
    perform vault.create_secret(encode(gen_random_bytes(24), 'hex'), 'invoice_intake_secret', 'Gmail Apps Script → invoice-scan email_intake');
  end if;
end $$;

create or replace function public.check_intake_secret(p_secret text) returns boolean
language sql stable security definer set search_path = public, vault as $$
  select exists (select 1 from vault.decrypted_secrets where name = 'invoice_intake_secret' and decrypted_secret = p_secret);
$$;
revoke all on function public.check_intake_secret(text) from public, anon, authenticated;
grant execute on function public.check_intake_secret(text) to service_role;

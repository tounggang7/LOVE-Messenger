-- Additive et sans suppression de données.

-- 1. Sécurité : un compte pouvait s'ajouter à n'importe quelle conversation.
-- Les conversations sont créées uniquement par les RPC SECURITY DEFINER.
drop policy if exists "Users can add themselves" on public.conversation_members;
drop policy if exists "Authenticated users can create conversations" on public.conversations;

revoke execute on function public.create_group_conversation(text, uuid[]) from public, anon;
revoke execute on function public.create_private_conversation(uuid) from public, anon;
revoke execute on function public.is_conversation_member(uuid) from public, anon;
grant execute on function public.create_group_conversation(text, uuid[]) to authenticated;
grant execute on function public.create_private_conversation(uuid) to authenticated;
grant execute on function public.is_conversation_member(uuid) to authenticated;
revoke execute on function public.handle_new_user() from public, anon, authenticated;

-- 2. Inscription : respecter l'identifiant choisi et éviter les doublons.
create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = '' as $$
declare base text; final text;
begin
  base := left(regexp_replace(coalesce(new.raw_user_meta_data->>'username', split_part(new.email,'@',1), ''), '[^a-zA-Z0-9_]', '', 'g'), 30);
  if length(base) < 3 then base := 'membre'; end if;
  final := base;
  if exists (select 1 from public.profiles where username = final) then
    final := left(base, 23) || '_' || substr(replace(new.id::text,'-',''), 1, 6);
  end if;
  insert into public.profiles (id, username, full_name)
  values (new.id, final, left(coalesce(nullif(trim(new.raw_user_meta_data->>'full_name'),''), base), 80))
  on conflict (id) do nothing;
  return new;
end $$;

-- 3. Modification et suppression de ses propres messages.
alter table public.messages add column if not exists edited_at timestamptz;
alter table public.messages add column if not exists deleted_at timestamptz;

create or replace function public.edit_message(p_message_id uuid, p_content text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if length(trim(coalesce(p_content,''))) = 0 or length(p_content) > 5000 then
    raise exception 'Message vide ou trop long';
  end if;
  update public.messages m set content = trim(p_content), edited_at = now()
  where m.id = p_message_id and m.sender_id = auth.uid() and m.message_type = 'text'
    and m.deleted_at is null and public.is_conversation_member(m.conversation_id);
  if not found then raise exception 'Modification refusée'; end if;
end $$;

create or replace function public.delete_message(p_message_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  update public.messages m set content = '', deleted_at = now()
  where m.id = p_message_id and m.sender_id = auth.uid()
    and m.deleted_at is null and public.is_conversation_member(m.conversation_id);
  if not found then raise exception 'Suppression refusée'; end if;
end $$;

revoke execute on function public.edit_message(uuid, text) from public, anon;
revoke execute on function public.delete_message(uuid) from public, anon;
grant execute on function public.edit_message(uuid, text) to authenticated;
grant execute on function public.delete_message(uuid) to authenticated;

-- 4. Archivage / épinglage (la sourdine utilise push_mutes).
create table if not exists public.conversation_preferences (
  user_id uuid not null references auth.users(id) on delete cascade,
  conversation_id uuid not null references public.conversations(id) on delete cascade,
  pinned boolean not null default false,
  archived boolean not null default false,
  primary key (user_id, conversation_id)
);
alter table public.conversation_preferences enable row level security;
revoke all on public.conversation_preferences from anon;
grant select, insert, update, delete on public.conversation_preferences to authenticated;
drop policy if exists conversation_preferences_own on public.conversation_preferences;
create policy conversation_preferences_own on public.conversation_preferences for all to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid() and public.is_conversation_member(conversation_id));

-- 5. Contacts.
create table if not exists public.contacts (
  user_id uuid not null references auth.users(id) on delete cascade,
  contact_id uuid not null references public.profiles(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (user_id, contact_id),
  check (user_id <> contact_id)
);
alter table public.contacts enable row level security;
revoke all on public.contacts from anon;
grant select, insert, delete on public.contacts to authenticated;
drop policy if exists contacts_own on public.contacts;
create policy contacts_own on public.contacts for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());

-- 6. Limite de taille des vocaux.
update storage.buckets set file_size_limit = 10485760
where id = 'voice-messages' and file_size_limit is null;

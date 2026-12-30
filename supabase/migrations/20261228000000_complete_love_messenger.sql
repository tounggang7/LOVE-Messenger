-- Complete Supabase schema for LOVE Messenger.

create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  username text not null unique check (char_length(username) between 3 and 30),
  full_name text not null check (char_length(full_name) between 1 and 80),
  avatar_url text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.conversations (
  id uuid primary key default gen_random_uuid(),
  name text,
  is_group boolean not null default false,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now()
);

create table if not exists public.conversation_members (
  conversation_id uuid not null references public.conversations(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  joined_at timestamptz not null default now(),
  primary key (conversation_id, user_id)
);

create table if not exists public.messages (
  id uuid primary key default gen_random_uuid(),
  conversation_id uuid not null references public.conversations(id) on delete cascade,
  sender_id uuid not null references auth.users(id) on delete cascade,
  content text not null,
  message_type text not null default 'text'
    check (message_type in ('text', 'image', 'file', 'audio')),
  created_at timestamptz not null default now()
);

create table if not exists public.message_reads (
  message_id uuid not null references public.messages(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (message_id, user_id)
);

create table if not exists public.message_reactions (
  message_id uuid not null references public.messages(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  reaction text not null check (reaction in ('❤️', '😂', '👍', '😮', '😢')),
  created_at timestamptz not null default now(),
  primary key (message_id, user_id)
);

create index if not exists conversations_created_at_idx
  on public.conversations(created_at desc);
create index if not exists conversation_members_user_id_idx
  on public.conversation_members(user_id);
create index if not exists messages_conversation_created_at_idx
  on public.messages(conversation_id, created_at);
create index if not exists message_reads_message_id_idx
  on public.message_reads(message_id);
create index if not exists message_reactions_message_id_idx
  on public.message_reactions(message_id);

alter table public.profiles enable row level security;
alter table public.conversations enable row level security;
alter table public.conversation_members enable row level security;
alter table public.messages enable row level security;
alter table public.message_reads enable row level security;
alter table public.message_reactions enable row level security;

grant select, insert, update on public.profiles to authenticated;
grant select on public.conversations to authenticated;
grant select on public.conversation_members to authenticated;
grant select, insert on public.messages to authenticated;
grant select, insert on public.message_reads to authenticated;
grant select, insert, update, delete on public.message_reactions to authenticated;

create or replace function public.is_conversation_member(target_conversation_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.conversation_members cm
    where cm.conversation_id = target_conversation_id
      and cm.user_id = auth.uid()
  );
$$;

revoke all on function public.is_conversation_member(uuid) from public;
grant execute on function public.is_conversation_member(uuid) to authenticated;

drop policy if exists "Profiles are readable by authenticated users" on public.profiles;
create policy "Profiles are readable by authenticated users"
  on public.profiles for select to authenticated
  using (true);

drop policy if exists "Users can insert their own profile" on public.profiles;
create policy "Users can insert their own profile"
  on public.profiles for insert to authenticated
  with check (id = auth.uid());

drop policy if exists "Users can update their own profile" on public.profiles;
create policy "Users can update their own profile"
  on public.profiles for update to authenticated
  using (id = auth.uid())
  with check (id = auth.uid());

drop policy if exists "Members can read conversations" on public.conversations;
create policy "Members can read conversations"
  on public.conversations for select to authenticated
  using (public.is_conversation_member(id));

drop policy if exists "Members can read conversation members" on public.conversation_members;
create policy "Members can read conversation members"
  on public.conversation_members for select to authenticated
  using (public.is_conversation_member(conversation_id));

drop policy if exists "Conversation members can read messages" on public.messages;
create policy "Conversation members can read messages"
  on public.messages for select to authenticated
  using (public.is_conversation_member(conversation_id));

drop policy if exists "Conversation members can send messages" on public.messages;
create policy "Conversation members can send messages"
  on public.messages for insert to authenticated
  with check (
    sender_id = auth.uid()
    and public.is_conversation_member(conversation_id)
  );

drop policy if exists "Conversation members can read read receipts" on public.message_reads;
create policy "Conversation members can read read receipts"
  on public.message_reads for select to authenticated
  using (
    exists (
      select 1
      from public.messages m
      where m.id = message_reads.message_id
        and public.is_conversation_member(m.conversation_id)
    )
  );

drop policy if exists "Users can mark messages as read" on public.message_reads;
create policy "Users can mark messages as read"
  on public.message_reads for insert to authenticated
  with check (
    user_id = auth.uid()
    and exists (
      select 1
      from public.messages m
      where m.id = message_reads.message_id
        and public.is_conversation_member(m.conversation_id)
    )
  );

drop policy if exists "Conversation members can read reactions" on public.message_reactions;
create policy "Conversation members can read reactions"
  on public.message_reactions for select to authenticated
  using (
    exists (
      select 1
      from public.messages m
      where m.id = message_reactions.message_id
        and public.is_conversation_member(m.conversation_id)
    )
  );

drop policy if exists "Members can add their own reactions" on public.message_reactions;
create policy "Members can add their own reactions"
  on public.message_reactions for insert to authenticated
  with check (
    user_id = auth.uid()
    and exists (
      select 1
      from public.messages m
      where m.id = message_reactions.message_id
        and public.is_conversation_member(m.conversation_id)
    )
  );

drop policy if exists "Members can update their own reactions" on public.message_reactions;
create policy "Members can update their own reactions"
  on public.message_reactions for update to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

drop policy if exists "Members can remove their own reactions" on public.message_reactions;
create policy "Members can remove their own reactions"
  on public.message_reactions for delete to authenticated
  using (user_id = auth.uid());

create or replace function public.handle_new_profile()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  base_username text;
begin
  base_username := lower(coalesce(
    new.raw_user_meta_data->>'username',
    split_part(coalesce(new.email, 'member'), '@', 1),
    'member'
  ));
  base_username := regexp_replace(base_username, '[^a-z0-9_]', '', 'g');
  base_username := left(base_username, 20);
  if char_length(base_username) < 3 then
    base_username := 'member';
  end if;

  insert into public.profiles(id, username, full_name)
  values (
    new.id,
    base_username || '_' || left(replace(new.id::text, '-', ''), 6),
    left(coalesce(
      new.raw_user_meta_data->>'full_name',
      split_part(coalesce(new.email, 'Member'), '@', 1),
      'Member'
    ), 80)
  )
  on conflict (id) do nothing;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_profile();

create or replace function public.create_private_conversation(target_user_id uuid)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  conversation uuid;
begin
  if target_user_id is null or target_user_id = auth.uid() then
    raise exception 'Invalid target user';
  end if;

  select c.id into conversation
  from public.conversations c
  where c.is_group = false
    and exists (
      select 1 from public.conversation_members cm
      where cm.conversation_id = c.id and cm.user_id = auth.uid()
    )
    and exists (
      select 1 from public.conversation_members cm
      where cm.conversation_id = c.id and cm.user_id = target_user_id
    )
    and (select count(*) from public.conversation_members cm where cm.conversation_id = c.id) = 2
  limit 1;

  if conversation is not null then
    return conversation;
  end if;

  insert into public.conversations(is_group, created_by)
  values(false, auth.uid())
  returning id into conversation;

  insert into public.conversation_members(conversation_id, user_id)
  values
    (conversation, auth.uid()),
    (conversation, target_user_id);

  return conversation;
end;
$$;

create or replace function public.create_group_conversation(group_name text, member_ids uuid[])
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  conversation uuid;
  member_id uuid;
begin
  if group_name is null or char_length(trim(group_name)) = 0 then
    raise exception 'Group name is required';
  end if;
  if member_ids is null or array_length(member_ids, 1) is null then
    raise exception 'At least one member is required';
  end if;

  insert into public.conversations(name, is_group, created_by)
  values(trim(group_name), true, auth.uid())
  returning id into conversation;

  insert into public.conversation_members(conversation_id, user_id)
  values(conversation, auth.uid())
  on conflict do nothing;

  foreach member_id in array member_ids
  loop
    if member_id is distinct from auth.uid() then
      insert into public.conversation_members(conversation_id, user_id)
      values(conversation, member_id)
      on conflict do nothing;
    end if;
  end loop;

  return conversation;
end;
$$;

grant execute on function public.create_private_conversation(uuid) to authenticated;
grant execute on function public.create_group_conversation(text, uuid[]) to authenticated;

insert into storage.buckets(id, name, public)
values
  ('avatars', 'avatars', true),
  ('chat-media', 'chat-media', false),
  ('voice-messages', 'voice-messages', false)
on conflict (id) do update set
  public = excluded.public;

drop policy if exists "Public avatar files are readable" on storage.objects;
create policy "Public avatar files are readable"
  on storage.objects for select
  using (bucket_id = 'avatars');

drop policy if exists "Users can upload their own avatar" on storage.objects;
create policy "Users can upload their own avatar"
  on storage.objects for insert to authenticated
  with check (
    bucket_id = 'avatars'
    and (storage.foldername(name))[1] = auth.uid()::text
  );

drop policy if exists "Users can update their own avatar" on storage.objects;
create policy "Users can update their own avatar"
  on storage.objects for update to authenticated
  using (
    bucket_id = 'avatars'
    and (storage.foldername(name))[1] = auth.uid()::text
  )
  with check (
    bucket_id = 'avatars'
    and (storage.foldername(name))[1] = auth.uid()::text
  );

drop policy if exists "Users can delete their own avatar" on storage.objects;
create policy "Users can delete their own avatar"
  on storage.objects for delete to authenticated
  using (
    bucket_id = 'avatars'
    and (storage.foldername(name))[1] = auth.uid()::text
  );

drop policy if exists "Conversation members can read chat media" on storage.objects;
create policy "Conversation members can read chat media"
  on storage.objects for select to authenticated
  using (
    bucket_id in ('chat-media', 'voice-messages')
    and public.is_conversation_member(((storage.foldername(name))[1])::uuid)
  );

drop policy if exists "Conversation members can upload chat media" on storage.objects;
create policy "Conversation members can upload chat media"
  on storage.objects for insert to authenticated
  with check (
    bucket_id in ('chat-media', 'voice-messages')
    and public.is_conversation_member(((storage.foldername(name))[1])::uuid)
  );

drop policy if exists "Conversation members can delete chat media" on storage.objects;
create policy "Conversation members can delete chat media"
  on storage.objects for delete to authenticated
  using (
    bucket_id in ('chat-media', 'voice-messages')
    and public.is_conversation_member(((storage.foldername(name))[1])::uuid)
  );

do $$
begin
  if exists (
    select 1 from pg_publication
    where pubname = 'supabase_realtime'
  ) then
    if not exists (
      select 1
      from pg_publication_tables
      where pubname = 'supabase_realtime'
        and schemaname = 'public'
        and tablename = 'messages'
    ) then
      alter publication supabase_realtime add table public.messages;
    end if;
    if not exists (
      select 1
      from pg_publication_tables
      where pubname = 'supabase_realtime'
        and schemaname = 'public'
        and tablename = 'message_reads'
    ) then
      alter publication supabase_realtime add table public.message_reads;
    end if;
    if not exists (
      select 1
      from pg_publication_tables
      where pubname = 'supabase_realtime'
        and schemaname = 'public'
        and tablename = 'message_reactions'
    ) then
      alter publication supabase_realtime add table public.message_reactions;
    end if;
  end if;
end
$$;

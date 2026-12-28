create table if not exists public.push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  endpoint text not null unique check (endpoint like 'https://%' and char_length(endpoint) <= 2048),
  p256dh text not null check (char_length(p256dh) between 40 and 200),
  auth text not null check (char_length(auth) between 16 and 200),
  device_id text not null check (char_length(device_id) between 1 and 128),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.push_preferences (
  user_id uuid primary key references auth.users(id) on delete cascade,
  show_message_preview boolean not null default false,
  updated_at timestamptz not null default now()
);

create table if not exists public.muted_conversations (
  user_id uuid not null references auth.users(id) on delete cascade,
  conversation_id uuid not null references public.conversations(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (user_id, conversation_id)
);

create table if not exists public.blocked_users (
  user_id uuid not null references auth.users(id) on delete cascade,
  blocked_user_id uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (user_id, blocked_user_id),
  check (user_id <> blocked_user_id)
);

create table if not exists public.active_conversation_devices (
  user_id uuid not null references auth.users(id) on delete cascade,
  device_id text not null,
  conversation_id uuid references public.conversations(id) on delete cascade,
  updated_at timestamptz not null default now(),
  primary key (user_id, device_id)
);

create index if not exists push_subscriptions_user_id_idx
  on public.push_subscriptions(user_id);
create index if not exists muted_conversations_conversation_id_idx
  on public.muted_conversations(conversation_id);
create index if not exists blocked_users_blocked_user_id_idx
  on public.blocked_users(blocked_user_id);
create index if not exists active_conversation_devices_conversation_idx
  on public.active_conversation_devices(conversation_id, updated_at);

alter table public.push_subscriptions enable row level security;
alter table public.push_preferences enable row level security;
alter table public.muted_conversations enable row level security;
alter table public.blocked_users enable row level security;
alter table public.active_conversation_devices enable row level security;

grant select, insert, update, delete on public.push_subscriptions to authenticated;
grant select, insert, update on public.push_preferences to authenticated;
grant select, insert, delete on public.muted_conversations to authenticated;
grant select, insert, delete on public.blocked_users to authenticated;
grant select, insert, update, delete on public.active_conversation_devices to authenticated;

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

drop policy if exists "Users manage their own push subscriptions" on public.push_subscriptions;
create policy "Users manage their own push subscriptions"
  on public.push_subscriptions for all to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

drop policy if exists "Users manage their own push preferences" on public.push_preferences;
create policy "Users manage their own push preferences"
  on public.push_preferences for all to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

drop policy if exists "Users manage their own muted conversations" on public.muted_conversations;
create policy "Users manage their own muted conversations"
  on public.muted_conversations for all to authenticated
  using (user_id = auth.uid())
  with check (
    user_id = auth.uid()
    and public.is_conversation_member(conversation_id)
  );

drop policy if exists "Users manage their own blocked users" on public.blocked_users;
create policy "Users manage their own blocked users"
  on public.blocked_users for all to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

drop policy if exists "Users manage active devices" on public.active_conversation_devices;
create policy "Users manage active devices"
  on public.active_conversation_devices for all to authenticated
  using (user_id = auth.uid())
  with check (
    user_id = auth.uid()
    and (
      conversation_id is null
      or public.is_conversation_member(conversation_id)
    )
  );

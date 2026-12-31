-- Signalisation d'appels (appliquée au projet xtfsunnhyupgfowhsrrb).
-- Additif : aucune table ni donnée modifiée.
drop policy if exists "call_inbox_receive_own" on realtime.messages;
create policy "call_inbox_receive_own" on realtime.messages
  for select to authenticated
  using (
    extension = 'broadcast'
    and topic = 'call-inbox:' || auth.uid()::text
  );

drop policy if exists "call_inbox_send_contact" on realtime.messages;
create policy "call_inbox_send_contact" on realtime.messages
  for insert to authenticated
  with check (
    extension = 'broadcast'
    and topic like 'call-inbox:%'
    and exists (
      select 1
      from public.conversation_members a
      join public.conversation_members b on b.conversation_id = a.conversation_id
      where a.user_id = auth.uid()
        and b.user_id::text = substring(topic from 12)
    )
  );

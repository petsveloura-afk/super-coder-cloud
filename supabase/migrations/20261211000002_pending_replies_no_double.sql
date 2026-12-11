-- Follow-up to 20261211000001 (additive): the safety net re-answers a customer ONLY after a failure that is known not to have
-- delivered anything (channel not connected / bridge restarting). A timeout or a cut connection is ambiguous — WhatsApp may have
-- taken the message — so a second, differently-worded answer could reach the customer twice; those are not retried here.

create or replace function public.ai_pending_replies(p_limit int default 20)
returns table (conversation_id uuid, organization_id uuid, message_id uuid, channel text)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select c.id, c.organization_id, lm.id, c.channel
    from public.conversations c
    join lateral (
      select m.id, m.direction, m.status, m.error, m.created_at, m.meta
        from public.messages m where m.conversation_id = c.id
       order by m.created_at desc limit 1
    ) lm on true
   where c.ai_mode = 'auto'
     and c.status = 'open'
     and c.last_message_at > now() - interval '3 hours'
     -- never groups / channels (negative Telegram chat ids) or automated e-mails (newsletters, bounces)
     and not (c.channel in ('telegram', 'telegram_user') and c.external_id like '-%')
     and coalesce(lm.meta ->> 'automated', '') <> 'true'
     and (
       (lm.direction = 'in' and lm.created_at < now() - interval '75 seconds')
       or (lm.direction = 'out' and coalesce(lm.meta ->> 'fallback', '') = 'true' and lm.created_at < now() - interval '60 seconds')
       -- an answer that never reached the customer (the channel was reconnecting): again, at most 3 failed tries within 30 minutes
       or (lm.direction = 'out' and lm.status = 'failed'
           and coalesce(lm.meta ->> 'held', '') = '' and coalesce(lm.meta ->> 'owner', '') <> 'true'
           and coalesce(lm.error, '') not like 'held_by%' and coalesce(lm.error, '') not in ('channel_not_connected', 'not_found', 'invalid_recipient')
           -- an UNCLEAR failure (timeout / connection cut after the request left) may have been delivered: a new answer could double it
           and coalesce(lm.error, '') !~* '(timeout|timed out|abort|econn|fetch failed|network|socket|bridge_50[024]|bridge_0)'
           and lm.created_at < now() - interval '45 seconds' and lm.created_at > now() - interval '30 minutes'
           and (select count(*) from public.messages f
                 where f.conversation_id = c.id and f.direction = 'out' and f.status = 'failed'
                   and f.created_at > coalesce((select max(i.created_at) from public.messages i where i.conversation_id = c.id and i.direction = 'in'), '-infinity'::timestamptz)) < 3)
     )
     and exists (
       select 1 from public.ai_agents a
        where a.organization_id = c.organization_id and a.enabled and c.channel = any (a.autopilot_channels))
   order by c.last_message_at
   limit greatest(1, least(p_limit, 100));
$$;

do $$ begin
  execute 'revoke execute on function public.ai_pending_replies(int) from public, anon, authenticated';
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    execute 'grant execute on function public.ai_pending_replies(int) to service_role';
  end if;
end $$;


do $$ begin
  execute 'revoke execute on function public.ai_pending_replies(int) from public, anon, authenticated';
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    execute 'grant execute on function public.ai_pending_replies(int) to service_role';
  end if;
end $$;

notify pgrst, 'reload schema';

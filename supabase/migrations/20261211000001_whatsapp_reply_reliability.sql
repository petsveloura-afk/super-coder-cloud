-- WhatsApp reply reliability — additive: two functions are replaced by versions that keep every existing rule and add a few.
--
-- 1) messages_conversation_state: an AUTOMATIC message from the owner's phone (a WhatsApp Business greeting / away message,
--    marked meta.auto by ingest_owner_message_v2) is not "a person answered". Before, it set last_human_at a second after the
--    customer's message, and the conversation guard (outbound_guard → "human_answered") then blocked the agent's reply.
-- 2) ai_pending_replies (the safety net): a reply that FAILED to reach the customer (the WhatsApp bridge was reconnecting at
--    that moment) is picked up again, up to 3 failed tries per customer message within 30 minutes. Before, a failed answer
--    left the customer without any reply for good.

create or replace function public.messages_conversation_state()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  conv public.conversations;
  human boolean;
begin
  select * into conv from public.conversations where id = new.conversation_id;
  if not found then return null; end if;

  if new.direction = 'in' then
    update public.conversations set last_customer_at = new.created_at where id = conv.id;
    if public.is_opt_out_text(new.body) then
      update public.messages set meta = meta || jsonb_build_object('opt', 'out') where id = new.id;
      update public.conversations set opt_out = true where organization_id = conv.organization_id
        and (id = conv.id or (conv.contact_id is not null and contact_id = conv.contact_id));
      if conv.contact_id is not null then
        update public.contacts set opted_out_at = now(), marketing_consent = false where id = conv.contact_id;
        insert into public.activities (organization_id, contact_id, type, payload)
        values (conv.organization_id, conv.contact_id, 'contact.opted_out', jsonb_build_object('channel', conv.channel));
      end if;
      perform public.cancel_pending_schedules(conv.organization_id, conv.id, 'opted_out', null, false);
    elsif public.is_opt_in_text(new.body) and conv.opt_out then
      update public.messages set meta = meta || jsonb_build_object('opt', 'in') where id = new.id;
      update public.conversations set opt_out = false where organization_id = conv.organization_id
        and (id = conv.id or (conv.contact_id is not null and contact_id = conv.contact_id));
      if conv.contact_id is not null then
        update public.contacts set opted_out_at = null where id = conv.contact_id;
        insert into public.activities (organization_id, contact_id, type, payload)
        values (conv.organization_id, conv.contact_id, 'contact.opted_in', jsonb_build_object('channel', conv.channel));
      end if;
    else
      -- the customer answered: every pending "if he doesn't answer" item is void — on all his channels
      perform public.cancel_pending_schedules(conv.organization_id, conv.id, 'customer_replied', null, true);
    end if;
    return null;
  end if;

  -- a person wrote (team member in the app, or the owner on his phone) — NOT an automatic greeting / away message from the phone
  human := (new.sent_by is not null or coalesce(new.meta ->> 'owner', '') = 'true') and coalesce(new.meta ->> 'auto', '') = '';
  if human then
    update public.conversations set last_human_at = new.created_at where id = conv.id;
    -- a person answered: automated follow-ups stop (scheduled messages a person wrote stay)
    perform public.cancel_pending_schedules(conv.organization_id, conv.id, 'human_replied', array['followup', 'sequence'], false);
  else
    update public.conversations set last_auto_at = new.created_at where id = conv.id;
    -- the AI agent answered: plan the follow-up of this silence (its own "follow up after N hours")
    if new.ai_agent_id is not null and coalesce(new.meta ->> 'followup', '') <> 'true' and coalesce(new.meta ->> 'fallback', '') <> 'true'
       and coalesce(new.meta ->> 'system', '') = '' then
      perform public.plan_followup(conv.id, (select a.followup_hours from public.ai_agents a where a.id = new.ai_agent_id), 1);
    end if;
  end if;
  return null;
end;
$$;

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

notify pgrst, 'reload schema';

-- Account-scoped Quaderno progress. Only the exchange function is exposed by PostgREST.
create schema if not exists quaderno_private;
revoke all on schema quaderno_private from public, anon;
grant usage on schema quaderno_private to authenticated;

create table quaderno_private.items (
  owner_id uuid not null references auth.users(id) on delete cascade,
  k text not null,
  v jsonb not null,
  s text collate "C" not null,
  rev bigint not null,
  primary key (owner_id, k),
  unique (owner_id, rev)
);
alter table quaderno_private.items enable row level security;
revoke all on quaderno_private.items from public, anon, authenticated;
grant select, insert, update on quaderno_private.items to authenticated;
create policy own_progress on quaderno_private.items to authenticated
  using (owner_id = (select auth.uid())) with check (owner_id = (select auth.uid()));

create function public.quaderno_sync(p_owner uuid, p_after bigint, p_changes jsonb)
returns jsonb language plpgsql security invoker set search_path = '' as $$
declare
  uid uuid := auth.uid();
  latest bigint;
  change jsonb;
  item_key text;
  stamp text;
  old quaderno_private.items%rowtype;
  page jsonb;
  acknowledged jsonb;
  next_cursor bigint;
begin
  -- Also binds an offline outbox to its original login during account switches.
  if uid is null or p_owner is distinct from uid then
    raise exception 'Account changed' using errcode = '42501';
  end if;
  if p_after is null or p_after < 0 or jsonb_typeof(p_changes) is distinct from 'array'
     or jsonb_array_length(p_changes) > 100 then
    raise exception 'Invalid sync request' using errcode = '22023';
  end if;

  if jsonb_array_length(p_changes) > 0 then
    -- Allocate revisions in commit order for each account so a reader cannot skip a concurrent edit.
    perform pg_advisory_xact_lock(hashtextextended(uid::text, 16371));
    select coalesce(max(rev), 0) into latest from quaderno_private.items where owner_id = uid;
    for change in select value from jsonb_array_elements(p_changes) loop
      item_key := change->>'k';
      stamp := change->>'s';
      if item_key is null or item_key !~ '^(draft|prefs|[ro]:[a-zA-Z0-9_-]{1,100})$'
         or stamp is null or stamp !~ '^(0|[0-9]{15}-[0-9a-f-]{36})$'
         or not (change ? 'v') or octet_length((change->'v')::text) > 4000000 then
        raise exception 'Invalid progress entry' using errcode = '22023';
      end if;
      select * into old from quaderno_private.items where owner_id = uid and k = item_key;
      if found then
        if left(item_key, 2) = 'r:' then
          -- A review has one immutable id. Undo is a permanent tombstone, including for late retries.
          if old.v = 'null'::jsonb or change->'v' <> 'null'::jsonb then continue; end if;
        elsif stamp = '0' or stamp collate "C" <= old.s then
          -- Legacy preferences and drafts (stamp 0) only fill missing records.
          continue;
        end if;
      end if;
      latest := latest + 1;
      insert into quaderno_private.items (owner_id,k,v,s,rev)
        values (uid,item_key,change->'v',stamp,latest)
        on conflict (owner_id,k) do update set v=excluded.v,s=excluded.s,rev=excluded.rev;
    end loop;
  end if;

  select coalesce(jsonb_agg(to_jsonb(t) order by rev), '[]'), coalesce(max(rev), p_after)
    into page, next_cursor from (
      select k,v,s,rev from quaderno_private.items where owner_id=uid and rev>p_after order by rev limit 250
    ) t;
  -- Return the authoritative value even when a rejected stale edit falls before the client's cursor.
  select coalesce(jsonb_agg(to_jsonb(t)), '[]') into acknowledged from (
    select k,v,s,rev from quaderno_private.items where owner_id=uid and
      k in (select value->>'k' from jsonb_array_elements(p_changes))
  ) t;
  return jsonb_build_object('page',page,'cursor',next_cursor,'more',jsonb_array_length(page)=250,'ack',acknowledged);
end;
$$;
revoke all on function public.quaderno_sync(uuid,bigint,jsonb) from public, anon;
grant execute on function public.quaderno_sync(uuid,bigint,jsonb) to authenticated;

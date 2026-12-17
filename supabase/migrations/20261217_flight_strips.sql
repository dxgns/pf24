alter table public.flight_plans
  add column if not exists assigned_runway varchar(8),
  add column if not exists cleared_route text,
  add column if not exists cleared_level varchar(8),
  add column if not exists squawk varchar(4),
  add column if not exists strip_notes text,
  add column if not exists control_position_code varchar(24),
  add column if not exists strip_updated_by text,
  add column if not exists strip_updated_at timestamptz;

update public.flight_plans
set cleared_route = coalesce(cleared_route, route),
    cleared_level = coalesce(cleared_level, flight_level),
    squawk = coalesce(squawk, transponder)
where cleared_route is null or cleared_level is null or squawk is null;

create table if not exists public.flight_strip_transfers (
  id uuid primary key default gen_random_uuid(),
  flight_plan_id uuid not null references public.flight_plans(id) on delete cascade,
  from_position_code varchar(24),
  to_position_code varchar(24) not null,
  transferred_by text not null,
  received_by text,
  transferred_at timestamptz not null default now(),
  note text
);

create index if not exists flight_strip_transfers_plan_idx
  on public.flight_strip_transfers(flight_plan_id, transferred_at desc);

create table if not exists public.flight_strip_notifications (
  id uuid primary key default gen_random_uuid(),
  event_type varchar(32) not null,
  target_position varchar(24),
  target_controller text,
  source_id text not null,
  flight_plan_id uuid references public.flight_plans(id) on delete cascade,
  payload jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  read_at timestamptz,
  unique (event_type, source_id, target_position)
);

create index if not exists flight_strip_notifications_inbox_idx
  on public.flight_strip_notifications(target_position, target_controller, created_at desc)
  where read_at is null;

alter table public.flight_strip_transfers enable row level security;
alter table public.flight_strip_notifications enable row level security;

create or replace function public.notify_ground_controller_login()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  source_position text;
  target_position text;
  target_controller text;
  target_positions text[] := '{}';
begin
  if tg_op = 'INSERT' then
    if new.is_active is distinct from true then return new; end if;
  else
    if new.is_active is distinct from true or old.is_active is true then return new; end if;
  end if;

  source_position := upper(trim(new.position));
  if source_position ~ '^[A-Z0-9]{4}_DEL$' then
    target_positions := array[regexp_replace(source_position, '_DEL$', '_GND')];
  elsif source_position ~ '^[A-Z0-9]{4}_GND$' then
    target_positions := array[regexp_replace(source_position, '_GND$', '_TWR')];
  elsif source_position ~ '^[A-Z0-9]{4}_TWR$' then
    target_positions := array[
      regexp_replace(source_position, '_TWR$', '_GND'),
      regexp_replace(source_position, '_TWR$', '_APP')
    ];
  elsif source_position ~ '^[A-Z0-9]{4}_APP$' then
    target_positions := array[
      regexp_replace(source_position, '_APP$', '_TWR'),
      'PF24_CTR'
    ];
  elsif source_position = 'PF24_CTR' then
    select coalesce(array_agg(distinct upper(position)), '{}')
    into target_positions
    from public.atc_sessions
    where is_active = true and upper(position) ~ '^[A-Z0-9]{4}_APP$';
  else
    return new;
  end if;

  foreach target_position in array target_positions loop
    for target_controller in
      select distinct controller_name
      from public.atc_sessions
      where upper(position) = target_position and is_active = true
    loop
      insert into public.flight_strip_notifications(
        event_type, target_position, target_controller, source_id, payload
      ) values (
        'sector_handoff_available',
        target_position,
        target_controller,
        new.id::text || ':' || target_position,
        jsonb_build_object(
          'source_position', source_position,
          'source_controller', new.controller_name,
          'target_position', target_position,
          'connected_at', new.started_at
        )
      ) on conflict do nothing;
    end loop;
  end loop;
  return new;
end;
$$;

drop trigger if exists atc_ground_login_notification on public.atc_sessions;
drop trigger if exists atc_adjacent_sector_notification on public.atc_sessions;
create trigger atc_adjacent_sector_notification
after insert or update of is_active, position on public.atc_sessions
for each row execute function public.notify_ground_controller_login();

create or replace function public.transfer_flight_strip(
  p_flight_plan_id uuid,
  p_to_position_code varchar,
  p_transferred_by text,
  p_note text default null
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  previous_position varchar(24);
  receiving_controller text;
begin
  if not exists (
    select 1 from public.atc_sessions
    where upper(position) = upper(p_to_position_code) and is_active = true
  ) then
    return false;
  end if;

  select control_position_code into previous_position
  from public.flight_plans
  where id = p_flight_plan_id and upper(status) in ('PENDING', 'APPROVED', 'ACTIVE')
  for update;
  if not found then return false; end if;

  select controller_name into receiving_controller
  from public.atc_sessions
  where upper(position) = upper(p_to_position_code) and is_active = true
  order by started_at desc
  limit 1;

  update public.flight_plans
  set control_position_code = upper(p_to_position_code),
      strip_updated_by = p_transferred_by,
      strip_updated_at = now(),
      updated_at = now()
  where id = p_flight_plan_id;

  insert into public.flight_strip_transfers(
    flight_plan_id, from_position_code, to_position_code, transferred_by, received_by, note
  ) values (
    p_flight_plan_id, previous_position, upper(p_to_position_code), p_transferred_by,
    receiving_controller, nullif(trim(p_note), '')
  );

  insert into public.flight_strip_notifications(
    event_type, target_position, target_controller, source_id, flight_plan_id, payload
  ) values (
    'strip_handoff', upper(p_to_position_code), receiving_controller,
    p_flight_plan_id::text || ':' || extract(epoch from clock_timestamp())::text,
    p_flight_plan_id,
    jsonb_build_object(
      'callsign', (select callsign from public.flight_plans where id = p_flight_plan_id),
      'from_position', previous_position,
      'to_position', upper(p_to_position_code),
      'transferred_by', p_transferred_by
    )
  );
  return true;
end;
$$;

revoke all on function public.transfer_flight_strip(uuid, varchar, text, text) from public, anon, authenticated;
grant execute on function public.transfer_flight_strip(uuid, varchar, text, text) to service_role;

revoke all on function public.notify_ground_controller_login() from public, anon, authenticated;
grant execute on function public.notify_ground_controller_login() to service_role;

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    begin
      alter publication supabase_realtime add table public.flight_plans;
    exception when duplicate_object then null;
    end;
    begin
      alter publication supabase_realtime add table public.atc_sessions;
    exception when duplicate_object then null;
    end;
    begin
      alter publication supabase_realtime add table public.flight_strip_transfers;
    exception when duplicate_object then null;
    end;
    begin
      alter publication supabase_realtime add table public.flight_strip_notifications;
    exception when duplicate_object then null;
    end;
  end if;
end;
$$;

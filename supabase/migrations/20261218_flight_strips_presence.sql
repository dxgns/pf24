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
  if source_position ~ '^[A-Z0-9]+_DEL$' then
    target_positions := array[regexp_replace(source_position, '_DEL$', '_GND')];
  elsif source_position ~ '^[A-Z0-9]+(_[A-Z0-9]+)?_GND$' then
    target_positions := array[regexp_replace(source_position, '(_[A-Z0-9]+)?_GND$', '_TWR')];
  elsif source_position ~ '^[A-Z0-9]+(_[A-Z0-9]+)?_TWR$' then
    target_positions := array[
      regexp_replace(source_position, '(_[A-Z0-9]+)?_TWR$', '_GND'),
      regexp_replace(source_position, '(_[A-Z0-9]+)?_TWR$', '_APP')
    ];
  elsif source_position ~ '^[A-Z0-9]+(_[A-Z0-9]+)?_APP$' then
    select coalesce(array_agg(distinct upper(position)), '{}')
    into target_positions
    from public.atc_sessions
    where is_active = true and upper(position) ~ '_CTR$';
  elsif source_position ~ '_CTR$' then
    select coalesce(array_agg(distinct upper(position)), '{}')
    into target_positions
    from public.atc_sessions
    where is_active = true and upper(position) ~ '_APP$';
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

create or replace function public.connect_flight_strip_position(
  p_controller_name text,
  p_position_code varchar,
  p_started_at timestamptz default now()
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  new_session_id uuid;
  occupant text;
  normalized_position text := upper(trim(p_position_code));
begin
  if coalesce(trim(p_controller_name), '') = '' or coalesce(normalized_position, '') = '' then
    return null;
  end if;

  perform pg_advisory_xact_lock(hashtext(normalized_position));
  begin
    select controller_name into occupant
    from public.atc_sessions
    where upper(position) = normalized_position and is_active = true
    limit 1;

    if found and lower(trim(occupant)) <> lower(trim(p_controller_name)) then
      return null;
    end if;

    update public.atc_sessions
    set is_active = false, ended_at = p_started_at
    where controller_name = p_controller_name and is_active = true;

    insert into public.atc_sessions(controller_name, position, started_at, is_active)
    values (p_controller_name, normalized_position, p_started_at, true)
    returning id into new_session_id;

    return new_session_id;
  exception when unique_violation then
    return null;
  end;
end;
$$;

revoke all on function public.connect_flight_strip_position(text, varchar, timestamptz) from public, anon, authenticated;
grant execute on function public.connect_flight_strip_position(text, varchar, timestamptz) to service_role;

-- Database of the online version (Supabase). The tables are private: only these functions reach them, with the secret of the server.
-- After running this file, add the SHA-256 of EDUVISION_SECRET to private.app_secret and the accounts to private.accounts.

create schema if not exists private;
revoke all on schema private from public, anon, authenticated;

create table private.app_secret (id boolean primary key default true check (id), sha256 text not null);
create table private.accounts (email text primary key check (email = lower(email)), name text not null, password_hash text not null, created_at timestamptz not null default now());
create table private.login_attempts (who text not null, at timestamptz not null default now());
create index login_attempts_who on private.login_attempts (who, at);
create table private.workspaces (
  owner text primary key, version integer not null default 0, data bytea,
  lock_token text, lock_until timestamptz, updated_at timestamptz not null default now());
create table private.files (
  owner text not null references private.workspaces(owner) on delete cascade, path text not null, data bytea not null,
  size integer generated always as (octet_length(data)) stored, primary key (owner, path));
create table private.ai_usage (day date not null, owner text not null, requests integer not null default 0, primary key (day, owner));
alter table private.app_secret enable row level security;
alter table private.accounts enable row level security;
alter table private.login_attempts enable row level security;
alter table private.workspaces enable row level security;
alter table private.files enable row level security;
alter table private.ai_usage enable row level security;

create function private.check_secret(p_secret text) returns void language plpgsql stable set search_path = '' as $$
begin
  if not exists (select 1 from private.app_secret where sha256 = encode(sha256(convert_to(coalesce(p_secret, ''), 'UTF8')), 'hex')) then
    raise exception 'refused' using errcode = '42501';
  end if;
end $$;

-- Sign-in: gives the password hash to the server, at most 10 attempts in 15 minutes for one visitor and 200 in total.
create function public.edu_account(p_secret text, p_email text, p_who text) returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_account private.accounts;
begin
  perform private.check_secret(p_secret);
  if (select count(*) from private.login_attempts where who = p_who and at > now() - interval '15 minutes') >= 10
     or (select count(*) from private.login_attempts where at > now() - interval '15 minutes') >= 200 then
    return jsonb_build_object('blocked', true);
  end if;
  insert into private.login_attempts(who) values (p_who);
  select * into v_account from private.accounts where email = lower(trim(p_email));
  return jsonb_build_object('blocked', false, 'email', v_account.email, 'name', v_account.name, 'password_hash', v_account.password_hash);
end $$;

-- Reads a workspace. With a token, also takes the only right to change it for some seconds.
create function public.edu_open(p_secret text, p_owner text, p_known integer, p_token text default null, p_seconds integer default 60) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v private.workspaces;
begin
  perform private.check_secret(p_secret);
  if p_token is not null then
    if not exists (select 1 from private.workspaces where owner = p_owner) then
      if p_owner like 'guest:%' and (select count(*) from private.workspaces) >= 400 then
        return jsonb_build_object('full', true);
      end if;
      insert into private.workspaces(owner) values (p_owner) on conflict do nothing;
    end if;
    update private.workspaces set lock_token = p_token, lock_until = now() + make_interval(secs => least(p_seconds, 120))
      where owner = p_owner and (lock_token is null or lock_until < now() or lock_token = p_token);
    if not found then return jsonb_build_object('locked', false); end if;
  end if;
  select * into v from private.workspaces where owner = p_owner;
  return jsonb_build_object('locked', p_token is not null, 'version', coalesce(v.version, 0),
    'data', case when v.version > 0 and v.version is distinct from p_known then encode(v.data, 'base64') end,
    'files', case when p_token is not null then (select coalesce(jsonb_agg(path), '[]'::jsonb) from private.files where owner = p_owner) end);
end $$;

-- Stores the new state (or only gives the right back), and forgets the files that are no longer used.
create function public.edu_save(p_secret text, p_owner text, p_token text, p_data text, p_drop text[] default '{}') returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_version integer;
begin
  perform private.check_secret(p_secret);
  if length(p_data) > 12000000 then raise exception 'workspace full' using errcode = '53100'; end if;
  update private.workspaces set version = version + (p_data is not null)::integer, data = coalesce(decode(p_data, 'base64'), data),
    lock_token = null, lock_until = null, updated_at = now() where owner = p_owner and lock_token = p_token returning version into v_version;
  if v_version is null then return jsonb_build_object('saved', false); end if;
  if cardinality(p_drop) > 0 then delete from private.files where owner = p_owner and path = any(p_drop); end if;
  return jsonb_build_object('saved', true, 'version', v_version);
end $$;

create function public.edu_put_file(p_secret text, p_owner text, p_token text, p_path text, p_data text) returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  v_limit bigint := case when p_owner like 'guest:%' then 12000000 else 80000000 end;
  v_used bigint; v_total bigint;
begin
  perform private.check_secret(p_secret);
  if not exists (select 1 from private.workspaces where owner = p_owner and lock_token = p_token) then return false; end if;
  select coalesce(sum(size) filter (where owner = p_owner), 0), coalesce(sum(size), 0) into v_used, v_total from private.files;
  if v_used + length(p_data)::bigint * 3 / 4 > v_limit or v_total > 350000000 then
    raise exception 'workspace full' using errcode = '53100';
  end if;
  insert into private.files(owner, path, data) values (p_owner, p_path, decode(p_data, 'base64')) on conflict (owner, path) do update set data = excluded.data;
  return true;
end $$;

create function public.edu_get_file(p_secret text, p_owner text, p_path text) returns text language plpgsql security definer set search_path = '' as $$
begin
  perform private.check_secret(p_secret);
  return (select encode(data, 'base64') from private.files where owner = p_owner and path = p_path);
end $$;

-- Counts one AI request; false when the day's share is used up.
create function public.edu_use_ai(p_secret text, p_owner text) returns boolean language plpgsql security definer set search_path = '' as $$
declare v_mine integer; v_guest boolean := p_owner like 'guest:%';
begin
  perform private.check_secret(p_secret);
  if v_guest and (select coalesce(sum(requests), 0) from private.ai_usage where day = current_date and owner like 'guest:%') >= 100 then return false; end if;
  insert into private.ai_usage(day, owner, requests) values (current_date, p_owner, 1)
    on conflict (day, owner) do update set requests = private.ai_usage.requests + 1 returning requests into v_mine;
  return v_mine <= case when v_guest then 15 else 300 end;
end $$;

-- Once a day: keeps the project awake and removes guests who have not come back for 14 days.
create function public.edu_daily(p_secret text) returns void language plpgsql security definer set search_path = '' as $$
begin
  perform private.check_secret(p_secret);
  delete from private.workspaces where owner like 'guest:%' and updated_at < now() - interval '14 days';
  delete from private.login_attempts where at < now() - interval '1 day';
  delete from private.ai_usage where day < current_date - 7;
end $$;

revoke all on function public.edu_account, public.edu_open, public.edu_save, public.edu_put_file, public.edu_get_file, public.edu_use_ai, public.edu_daily from public, authenticated;
grant execute on function public.edu_account, public.edu_open, public.edu_save, public.edu_put_file, public.edu_get_file, public.edu_use_ai, public.edu_daily to anon;

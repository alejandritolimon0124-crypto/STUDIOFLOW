-- Applied manually to Studio Flow production on 2026-12-27. Re-runnable setup for other environments.
begin;
create schema if not exists studio_flow_quick_private;
revoke all on schema studio_flow_quick_private from public;
grant usage on schema studio_flow_quick_private to anon, authenticated;
create table if not exists studio_flow_quick_private.payment_cards (
 token text primary key check (token ~ '^[0-9a-f]{64}$'), artist_id uuid not null references public.artists(id) on delete cascade,
 amount numeric(10,2) not null check (amount > 0 and amount <= 9999999), kind text not null check (kind in ('Anticipo','Pago total')),
 concept text not null default '', bank_name text not null, account_holder text not null, clabe text not null check (clabe ~ '^[0-9]{18}$'),
 expires_at timestamptz not null default (now() + interval '7 days')
);
alter table studio_flow_quick_private.payment_cards enable row level security;
revoke all on studio_flow_quick_private.payment_cards from public, anon, authenticated;
create index if not exists payment_cards_artist_expiry on studio_flow_quick_private.payment_cards(artist_id,expires_at);
create or replace function studio_flow_quick_private.create_card(p_artist_id uuid,p_amount numeric,p_kind text,p_concept text) returns text language plpgsql security definer set search_path = '' as $$
declare settings public.business_payment_settings%rowtype; new_token text;
begin
 if auth.uid() is null or not exists(select 1 from public.artists a where a.id=p_artist_id and a.profile_id=auth.uid()) then raise exception 'No tienes acceso a este perfil'; end if;
 if p_amount is null or p_amount<=0 or p_amount>9999999 or p_amount<>round(p_amount,2) or p_kind is null or p_kind not in ('Anticipo','Pago total') or length(coalesce(p_concept,''))>120 then raise exception 'Solicitud inválida'; end if;
 select * into settings from public.business_payment_settings where scope_type='artist' and scope_id=p_artist_id;
 if not found or coalesce(trim(settings.bank_name),'')='' or coalesce(trim(settings.account_holder),'')='' or coalesce(trim(settings.clabe),'') !~ '^[0-9]{18}$' then raise exception 'Datos bancarios incompletos'; end if;
 delete from studio_flow_quick_private.payment_cards where artist_id=p_artist_id and expires_at<=now();
 new_token := replace(gen_random_uuid()::text,'-','') || replace(gen_random_uuid()::text,'-','');
 insert into studio_flow_quick_private.payment_cards(token,artist_id,amount,kind,concept,bank_name,account_holder,clabe) values(new_token,p_artist_id,p_amount,p_kind,coalesce(trim(p_concept),''),trim(settings.bank_name),trim(settings.account_holder),trim(settings.clabe));
 return new_token;
end $$;
revoke all on function studio_flow_quick_private.create_card(uuid,numeric,text,text) from public,anon,authenticated;
grant execute on function studio_flow_quick_private.create_card(uuid,numeric,text,text) to authenticated;
create or replace function studio_flow_quick_private.read_card(p_token text) returns jsonb language sql stable security definer set search_path = '' as $$
 select jsonb_build_object('businessName',a.display_name,'bankName',c.bank_name,'accountHolder',c.account_holder,'clabe',c.clabe,'amount',c.amount,'kind',c.kind,'concept',c.concept,'expiresAt',c.expires_at) from studio_flow_quick_private.payment_cards c join public.artists a on a.id=c.artist_id join public.business_payment_settings b on b.scope_type='artist' and b.scope_id=c.artist_id and trim(b.bank_name)=c.bank_name and trim(b.account_holder)=c.account_holder and trim(b.clabe)=c.clabe where c.token=p_token and p_token ~ '^[0-9a-f]{64}$' and c.expires_at>now();
$$;
revoke all on function studio_flow_quick_private.read_card(text) from public,anon,authenticated;
grant execute on function studio_flow_quick_private.read_card(text) to anon,authenticated;
create or replace function public.studio_flow_create_quick_payment_card(p_artist_id uuid,p_amount numeric,p_kind text,p_concept text) returns text language sql security invoker set search_path = '' as $$ select studio_flow_quick_private.create_card(p_artist_id,p_amount,p_kind,p_concept); $$;
revoke all on function public.studio_flow_create_quick_payment_card(uuid,numeric,text,text) from public,anon,authenticated;
grant execute on function public.studio_flow_create_quick_payment_card(uuid,numeric,text,text) to authenticated;
create or replace function public.studio_flow_get_quick_payment_card(p_token text) returns jsonb language sql stable security invoker set search_path = '' as $$ select studio_flow_quick_private.read_card(p_token); $$;
revoke all on function public.studio_flow_get_quick_payment_card(text) from public,anon,authenticated;
grant execute on function public.studio_flow_get_quick_payment_card(text) to anon,authenticated;
notify pgrst,'reload schema';
commit;

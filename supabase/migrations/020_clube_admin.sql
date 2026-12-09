-- ═══════════════════════════════════════════════════════════════════════════
-- 020_clube_admin.sql — CLUBE AVILEZ: entrada simples + gestão no Admin
--
-- INCREMENTAL (roda DEPOIS da 019). Não apaga tabelas, não mexe em pedidos nem
-- em valores financeiros. RLS continua: nada novo é público além de club_enter.
--   1) entrar no Clube com NOME + WHATSAPP (o mesmo dos pedidos)
--   2) admin: excluir participante, retirar/adicionar selo, consultas e contadores
--   3) hambúrgueres do prêmio: tira combos da pré-seleção automática
-- ═══════════════════════════════════════════════════════════════════════════

-- ── colunas novas (não destrutivas) ──
-- selo retirado pelo admin não volta sozinho quando o pedido é reprocessado
alter table club_stamps add column if not exists admin_locked boolean not null default false;
-- motivo do selo lançado à mão pelo admin
alter table club_stamps add column if not exists note text;

-- participante excluído pelo admin: pedidos ANTERIORES à exclusão não contam mais
create table if not exists club_member_resets (
  phone_key   text primary key,
  reset_at    timestamptz not null default now(),
  reason      text,
  actor_id    uuid,
  actor_name  text
);
alter table club_member_resets enable row level security;
drop policy if exists club_member_resets_admin_read on club_member_resets;
create policy club_member_resets_admin_read on club_member_resets for select using (is_admin());

-- ── prêmio: combos não entram na pré-seleção (o admin escolhe na aba Ajustes) ──
update club_settings s
   set reward_product_ids = coalesce(array(
         select x from unnest(s.reward_product_ids) x
           join products p on p.id = x
          where p.name !~* '^\s*combo' and coalesce(p.category_id, '') <> 'combos'), '{}')
 where s.id = 1
   and exists (select 1 from unnest(s.reward_product_ids) x join products p on p.id = x
                where p.name ~* '^\s*combo' or p.category_id = 'combos');

-- ═════════════════════ 1) REGRAS QUE MUDAM ═════════════════════

-- primeiro nome "normalizado" (sem acento, minúsculo) para conferir o nome digitado
create or replace function club_name_key(p text)
returns text language sql immutable as $$
  select nullif(split_part(lower(translate(trim(regexp_replace(coalesce(p, ''), '\s+', ' ', 'g')),
    'ÁÀÂÃÄÉÈÊËÍÌÎÏÓÒÔÕÖÚÙÛÜÇÑáàâãäéèêëíìîïóòôõöúùûüçñ',
    'AAAAAEEEEIIIIOOOOOUUUUCNaaaaaeeeeiiiiooooouuuucn')), ' ', 1), '');
$$;

-- pedido conta para o clube? (+ ignora pedidos de antes de uma exclusão pelo admin)
create or replace function club_order_qualifies(o orders, s club_settings)
returns boolean language sql stable as $$
  select o.customer_id is not null
     and s.started_at is not null
     and o.created_at >= s.started_at
     and o.status <> 'cancelado'
     and ((o.channel = 'site' and o.status = 'entregue')
       or (o.channel = 'pdv'  and o.paid_at is not null))
     and club_order_value(o) >= s.min_order_value
     and not exists (select 1 from club_member_resets r join customers c on club_phone_key(c.phone_digits) = r.phone_key
                      where c.id = o.customer_id and o.created_at <= r.reset_at);
$$;

-- ★ contabilização (igual à 019; única mudança marcada com [020])
create or replace function club_sync_order(p_order_id uuid)
returns void language plpgsql security definer set search_path = public as $$
declare
  o orders%rowtype; s club_settings := club_cfg(); m club_members%rowtype;
  st club_stamps%rowtype; r club_referrals%rowtype; v_ok boolean; v_flags jsonb; v_referrer uuid;
begin
  select * into o from orders where id = p_order_id;
  if not found then return; end if;
  v_ok := club_order_qualifies(o, s);
  m := club_member_of(o.customer_id);

  -- recompensa usada num pedido cancelado volta a ficar disponível
  if o.status = 'cancelado' then
    update club_rewards set status = 'disponivel', redeemed_at = null, redeemed_order_id = null,
           redeemed_order_number = null, redeemed_channel = null,
           discount_amount = null, redeemed_by = null, redeemed_by_name = null
     where redeemed_order_id = o.id and status = 'resgatada'
     returning customer_id into v_referrer;
    if found then perform club_log(v_referrer, o.id, 'resgate_devolvido', jsonb_build_object('motivo', 'pedido cancelado')); end if;
  end if;

  -- ── SELO ──
  select * into st from club_stamps where order_id = o.id;
  if v_ok and s.active then
    if m.customer_id is null then m := club_ensure_member(o.customer_id, o.channel); end if;
    if m.customer_id is not null and m.status = 'ativo' then
      if st.id is null then
        insert into club_stamps(customer_id, order_id, order_number, channel, order_value)
        values (m.customer_id, o.id, o.order_number, o.channel, club_order_value(o))
        on conflict (order_id) do nothing;
        if found then
          perform club_log(m.customer_id, o.id, 'selo_concedido', jsonb_build_object('canal', o.channel, 'valor', club_order_value(o)));
          perform club_check_cycles(m.customer_id);
        end if;
      elsif st.status = 'estornado' and not st.admin_locked then   -- [020] retirado pelo admin: não volta
        update club_stamps set status = 'valido', revoked_at = null, revoke_reason = null, cycle_id = null,
               order_value = club_order_value(o) where id = st.id;
        perform club_log(m.customer_id, o.id, 'selo_restaurado', '{}'::jsonb);
        perform club_check_cycles(m.customer_id);
      end if;
    end if;
  elsif not v_ok and st.id is not null and st.status = 'valido' then
    perform club_revoke_stamp(st.id, case when o.status = 'cancelado' then 'pedido cancelado' else 'pedido deixou de ser elegível' end);
  end if;

  -- ── INDICAÇÃO (lado do indicado) ──
  if m.customer_id is not null then
    select * into r from club_referrals where referred_id = m.customer_id for update;
    if found then
      if v_ok and s.active and r.status = 'pendente' then
        v_flags := club_referral_flags(r, o);
        update club_referrals set
          status = case when jsonb_array_length(v_flags) > 0 then 'em_analise' else 'valida' end,
          flags = v_flags, validated_order_id = o.id, validated_channel = o.channel, validated_at = now(),
          reason = case when jsonb_array_length(v_flags) > 0 then 'Revisão necessária' else null end
         where id = r.id;
        perform club_log(r.referrer_id, o.id,
          case when jsonb_array_length(v_flags) > 0 then 'indicacao_em_analise' else 'indicacao_validada' end,
          jsonb_build_object('indicado', r.referred_id, 'sinais', v_flags));
        perform club_check_referral_goals(r.referrer_id);
      elsif not v_ok and r.validated_order_id = o.id and r.status in ('valida','em_analise') then
        update club_referrals set status = 'pendente', validated_order_id = null, validated_channel = null,
               validated_at = null, flags = '[]', reason = 'Pedido que validou foi cancelado/deixou de valer'
         where id = r.id;
        perform club_log(r.referrer_id, o.id, 'indicacao_revertida', jsonb_build_object('indicado', r.referred_id));
        perform club_check_referral_goals(r.referrer_id);
      end if;
    end if;
  end if;
end $$;

-- ═════════════════════ 2) ENTRAR NO CLUBE (site) ═════════════════════
-- Nome + WhatsApp. Se o WhatsApp já tem cadastro, o PRIMEIRO NOME precisa bater
-- com o dos pedidos. Se não tem, cria o cadastro (pode pegar o link sem ter pedido).
-- Limites: 5 erros/hora por telefone; 60 cadastros novos/hora no total.
create or replace function club_enter(p_name text, p_phone text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  s club_settings := club_cfg();
  v_key text := club_phone_key(p_phone);
  v_name text := nullif(trim(regexp_replace(coalesce(p_name, ''), '\s+', ' ', 'g')), '');
  c customers%rowtype; m club_members%rowtype; v_new boolean := false; v_stored text;
begin
  if not (s.active and s.started_at is not null and now() >= s.started_at) then raise exception 'CLUBE_INATIVO'; end if;
  if v_name is null or length(v_name) < 2 or length(v_name) > 80 or club_name_key(v_name) is null then
    raise exception 'CLUBE_NOME_INVALIDO';
  end if;
  if v_key is null or length(v_key) not in (10, 11) then raise exception 'CLUBE_TELEFONE_INVALIDO'; end if;
  if (select count(*) from club_identify_attempts
       where phone_key = v_key and not ok and created_at > now() - interval '1 hour') >= 5 then
    raise exception 'CLUBE_MUITAS_TENTATIVAS';
  end if;

  select * into c from customers where club_phone_key(phone_digits) = v_key
   order by (phone_digits = v_key) desc, created_at limit 1;
  if c.id is not null then
    v_stored := coalesce(club_name_key(c.name), '');
    if v_stored not in ('', 'cliente') and v_stored <> club_name_key(v_name) then
      insert into club_identify_attempts(phone_key, ok) values (v_key, false);   -- fica gravado (sem exception)
      return jsonb_build_object('ok', false, 'error', 'CLUBE_NOME_NAO_CONFERE');
    end if;
    if v_stored in ('', 'cliente') then update customers set name = v_name where id = c.id; end if;
  else
    if (select count(*) from club_events where kind = 'cadastro_pelo_site'
         and created_at > now() - interval '1 hour') >= 60 then
      raise exception 'CLUBE_MUITAS_TENTATIVAS';
    end if;
    insert into customers(name, phone, phone_digits) values (v_name, trim(p_phone), v_key) returning * into c;
    v_new := true;
  end if;

  insert into club_identify_attempts(phone_key, ok) values (v_key, true);
  m := club_member_of(c.id);
  if m.customer_id is null then m := club_ensure_member(c.id, 'site'); end if;
  if m.customer_id is null then raise exception 'CLUBE_TELEFONE_INVALIDO'; end if;
  perform club_log(m.customer_id, null, case when v_new then 'cadastro_pelo_site' else 'entrada_pelo_site' end, '{}'::jsonb);
  return jsonb_build_object('ok', true, 'portal_token', m.portal_token, 'referral_code', m.referral_code,
                            'first_name', split_part(v_name, ' ', 1));
end $$;

-- ═════════════════════ 3) ADMIN — AÇÕES ═════════════════════

-- retirar um selo (fica estornado e travado; desfaz o cartão se o prêmio ainda não foi usado)
create or replace function club_admin_remove_stamp(p_stamp_id uuid, p_reason text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare st club_stamps%rowtype;
begin
  if not is_admin() then raise exception 'NAO_AUTORIZADO'; end if;
  if nullif(trim(coalesce(p_reason, '')), '') is null then raise exception 'MOTIVO_OBRIGATORIO'; end if;
  select * into st from club_stamps where id = p_stamp_id for update;
  if not found or st.status <> 'valido' then raise exception 'CLUBE_SELO_INDISPONIVEL'; end if;
  update club_stamps set admin_locked = true where id = st.id;
  perform club_revoke_stamp(st.id, 'retirado pelo admin: ' || trim(p_reason));
  perform club_log(st.customer_id, st.order_id, 'selo_retirado_admin',
                   jsonb_build_object('selo_id', st.id, 'pedido', st.order_number, 'motivo', trim(p_reason)));
  return club_member_summary(st.customer_id, false);
end $$;

-- lançar um selo à mão (ex.: venda no balcão antes do PDV pedir o telefone)
create or replace function club_admin_add_stamp(p_customer uuid, p_reason text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare m club_members%rowtype; v_id uuid;
begin
  if not is_admin() then raise exception 'NAO_AUTORIZADO'; end if;
  if nullif(trim(coalesce(p_reason, '')), '') is null then raise exception 'MOTIVO_OBRIGATORIO'; end if;
  select * into m from club_members where customer_id = p_customer for update;
  if not found then raise exception 'CLUBE_PARTICIPANTE_NAO_ENCONTRADO'; end if;
  if m.status <> 'ativo' then raise exception 'CLUBE_PARTICIPANTE_BLOQUEADO'; end if;
  insert into club_stamps(customer_id, order_id, order_number, channel, order_value, note)
  values (m.customer_id, null, null, 'manual', 0, trim(p_reason)) returning id into v_id;
  perform club_log(m.customer_id, null, 'selo_manual', jsonb_build_object('selo_id', v_id, 'motivo', trim(p_reason)));
  perform club_check_cycles(m.customer_id);
  return club_member_summary(m.customer_id, false);
end $$;

-- excluir participante do Clube: apaga cartão, selos, prêmios e indicações dele.
-- NÃO apaga cliente nem pedidos. Quem ele indicou/quem indicou ele é recalculado.
-- Se voltar a comprar, entra de novo do zero (pedidos antigos não contam).
create or replace function club_admin_delete_member(p_customer uuid, p_reason text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare m club_members%rowtype; v_refs uuid[]; r uuid; v_name text; v_counts jsonb;
begin
  if not is_admin() then raise exception 'NAO_AUTORIZADO'; end if;
  if nullif(trim(coalesce(p_reason, '')), '') is null then raise exception 'MOTIVO_OBRIGATORIO'; end if;
  select * into m from club_members where customer_id = p_customer for update;
  if not found then raise exception 'CLUBE_PARTICIPANTE_NAO_ENCONTRADO'; end if;
  select name into v_name from customers where id = m.customer_id;
  v_counts := jsonb_build_object(
    'selos', (select count(*) from club_stamps where customer_id = m.customer_id and status = 'valido'),
    'premios', (select count(*) from club_rewards where customer_id = m.customer_id),
    'indicacoes', (select count(*) from club_referrals where referrer_id = m.customer_id));
  select array_agg(distinct referrer_id) into v_refs from club_referrals where referred_id = m.customer_id;

  delete from club_referrals where referrer_id = m.customer_id or referred_id = m.customer_id;
  delete from club_rewards   where customer_id = m.customer_id;
  delete from club_stamps    where customer_id = m.customer_id;
  delete from club_cycles    where customer_id = m.customer_id;
  delete from club_members   where customer_id = m.customer_id;
  insert into club_member_resets(phone_key, reset_at, reason, actor_id, actor_name)
  values (m.phone_key, now(), trim(p_reason), auth.uid(), (select display_name from admin_profiles where id = auth.uid()))
  on conflict (phone_key) do update set reset_at = excluded.reset_at, reason = excluded.reason,
                                        actor_id = excluded.actor_id, actor_name = excluded.actor_name;
  foreach r in array coalesce(v_refs, '{}'::uuid[]) loop perform club_check_referral_goals(r); end loop;
  perform club_log(m.customer_id, null, 'participante_excluido',
    jsonb_build_object('nome', v_name, 'codigo', m.referral_code, 'motivo', trim(p_reason)) || v_counts);
  return jsonb_build_object('ok', true);
end $$;

-- ═════════════════════ 4) ADMIN — CONSULTAS ═════════════════════

-- números gerais do Clube
create or replace function club_admin_overview()
returns jsonb language plpgsql security definer set search_path = public as $$
declare s club_settings := club_cfg(); v_month timestamptz;
begin
  if not is_admin() then raise exception 'NAO_AUTORIZADO'; end if;
  perform club_expire_rewards(null);
  v_month := date_trunc('month', now() at time zone 'America/Sao_Paulo') at time zone 'America/Sao_Paulo';
  return jsonb_build_object(
    'settings', to_jsonb(s),
    'live', s.active and s.started_at is not null and now() >= s.started_at,
    'reward_products', coalesce((select jsonb_agg(jsonb_build_object('id', p.id, 'name', p.name) order by p.name)
        from products p where p.id = any(s.reward_product_ids)), '[]'::jsonb),
    'members', (select count(*) from club_members),
    'members_blocked', (select count(*) from club_members where status = 'bloqueado'),
    'members_month', (select count(*) from club_members where joined_at >= v_month),
    'members_with_stamps', (select count(distinct customer_id) from club_stamps where status = 'valido' and cycle_id is null),
    'stamps_total', (select count(*) from club_stamps where status = 'valido'),
    'stamps_month', (select count(*) from club_stamps where status = 'valido' and created_at >= v_month),
    'stamps_revoked', (select count(*) from club_stamps where status = 'estornado'),
    'cycles_completed', (select count(*) from club_cycles where status = 'completo'),
    'rewards_available', (select count(*) from club_rewards where status = 'disponivel'),
    'rewards_redeemed', (select count(*) from club_rewards where status = 'resgatada'),
    'rewards_expired', (select count(*) from club_rewards where status = 'expirada'),
    'burgers_redeemed', (select count(*) from club_rewards where status = 'resgatada' and kind = 'hamburguer_gratis'),
    'discounts_redeemed', (select count(*) from club_rewards where status = 'resgatada' and kind = 'desconto_percentual'),
    'discount_total', (select coalesce(sum(discount_amount), 0) from club_rewards where status = 'resgatada'),
    'referrals_valid', (select count(*) from club_referrals where status = 'valida'),
    'referrals_pending', (select count(*) from club_referrals where status = 'pendente'),
    'referrals_review', (select count(*) from club_referrals where status = 'em_analise'),
    'referrals_refused', (select count(*) from club_referrals where status = 'recusada'),
    'referrers', (select count(distinct referrer_id) from club_referrals),
    'alerts', (select count(*) from club_events where kind like 'alerta%' and created_at > now() - interval '30 days'));
end $$;

-- lista de participantes (busca por nome, telefone ou código)
create or replace function club_admin_members(p_search text default null, p_filter text default 'todos',
                                              p_limit int default 50, p_offset int default 0)
returns jsonb language plpgsql security definer set search_path = public as $$
declare s club_settings := club_cfg(); v_q text := nullif(trim(coalesce(p_search, '')), ''); v_d text; res jsonb;
begin
  if not is_admin() then raise exception 'NAO_AUTORIZADO'; end if;
  v_d := nullif(regexp_replace(coalesce(v_q, ''), '\D', '', 'g'), '');
  with base as (
    select m.customer_id, c.name, c.phone, m.phone_key, m.referral_code, m.status, m.joined_at,
      (select count(*) from club_stamps st where st.customer_id = m.customer_id and st.status = 'valido' and st.cycle_id is null) as stamps,
      (select count(*) from club_cycles cy where cy.customer_id = m.customer_id and cy.status = 'completo') as cycles,
      (select count(*) from club_rewards rw where rw.customer_id = m.customer_id and rw.status = 'disponivel') as rewards_available,
      (select count(*) from club_referrals r where r.referrer_id = m.customer_id and r.status = 'valida') as ref_valid,
      (select count(*) from club_referrals r where r.referrer_id = m.customer_id and r.status in ('pendente','em_analise')) as ref_pending,
      greatest(m.joined_at,
        (select max(st.created_at) from club_stamps st where st.customer_id = m.customer_id),
        (select max(r.created_at) from club_referrals r where r.referrer_id = m.customer_id)) as last_activity
      from club_members m join customers c on c.id = m.customer_id
     where v_q is null
        or c.name ilike '%' || v_q || '%'
        or m.referral_code ilike '%' || v_q || '%'
        or (v_d is not null and length(v_d) >= 3 and m.phone_key like '%' || club_phone_key(v_d) || '%')
  ), f as (
    select * from base where case coalesce(p_filter, 'todos')
      when 'premio' then rewards_available > 0
      when 'quase' then stamps >= greatest(s.stamps_per_cycle - 2, 1)
      when 'indicadores' then ref_valid + ref_pending > 0
      when 'bloqueados' then status = 'bloqueado'
      else true end
  )
  select jsonb_build_object(
    'total', (select count(*) from f),
    'stamps_per_cycle', s.stamps_per_cycle,
    'rows', coalesce((select jsonb_agg(to_jsonb(x) order by x.last_activity desc nulls last)
                        from (select * from f order by last_activity desc nulls last, name
                               limit greatest(least(coalesce(p_limit, 50), 200), 1) offset greatest(coalesce(p_offset, 0), 0)) x), '[]'::jsonb))
    into res;
  return res;
end $$;

-- ficha completa de um participante
create or replace function club_admin_member(p_customer uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare m club_members%rowtype; c customers%rowtype;
begin
  if not is_admin() then raise exception 'NAO_AUTORIZADO'; end if;
  select * into m from club_members where customer_id = p_customer;
  if not found then raise exception 'CLUBE_PARTICIPANTE_NAO_ENCONTRADO'; end if;
  select * into c from customers where id = m.customer_id;
  return jsonb_build_object(
    'customer_id', m.customer_id, 'name', c.name, 'phone', c.phone, 'phone_key', m.phone_key,
    'referral_code', m.referral_code, 'status', m.status, 'status_reason', m.status_reason,
    'joined_at', m.joined_at, 'joined_channel', m.joined_channel,
    'orders_count', (select count(*) from orders x join customers cc on cc.id = x.customer_id
                      where club_phone_key(cc.phone_digits) = m.phone_key and x.status <> 'cancelado'))
    || club_member_summary(m.customer_id, false)
    || jsonb_build_object(
    'stamp_list', coalesce((select jsonb_agg(jsonb_build_object(
        'id', st.id, 'order_number', st.order_number, 'channel', st.channel, 'value', st.order_value,
        'status', st.status, 'created_at', st.created_at, 'revoked_at', st.revoked_at, 'revoke_reason', st.revoke_reason,
        'note', st.note, 'current', st.status = 'valido' and st.cycle_id is null,
        'cycle_number', (select cy.number from club_cycles cy where cy.id = st.cycle_id))
        order by st.created_at desc)
        from (select * from club_stamps where customer_id = m.customer_id order by created_at desc limit 200) st), '[]'::jsonb),
    'cycles', coalesce((select jsonb_agg(jsonb_build_object(
        'number', cy.number, 'completed_at', cy.completed_at, 'status', cy.status,
        'reward_status', rw.status, 'product', rw.chosen_product_name, 'redeemed_at', rw.redeemed_at,
        'redeemed_order_number', rw.redeemed_order_number)
        order by cy.number desc)
        from club_cycles cy left join club_rewards rw on rw.cycle_id = cy.id and rw.status <> 'cancelada'
       where cy.customer_id = m.customer_id), '[]'::jsonb),
    'rewards', coalesce((select jsonb_agg(jsonb_build_object(
        'id', rw.id, 'kind', rw.kind, 'source', rw.source, 'discount_pct', rw.discount_pct, 'status', rw.status,
        'created_at', rw.created_at, 'expires_at', rw.expires_at, 'redeemed_at', rw.redeemed_at,
        'redeemed_order_number', rw.redeemed_order_number, 'redeemed_channel', rw.redeemed_channel,
        'chosen_product_name', rw.chosen_product_name, 'discount_amount', rw.discount_amount,
        'cancelled_at', rw.cancelled_at, 'cancel_reason', rw.cancel_reason)
        order by rw.created_at desc) from club_rewards rw where rw.customer_id = m.customer_id), '[]'::jsonb),
    'referrals', coalesce((select jsonb_agg(jsonb_build_object(
        'id', r.id, 'name', cc.name, 'phone', cc.phone, 'status', r.status, 'flags', r.flags, 'reason', r.reason,
        'channel', r.channel, 'created_at', r.created_at, 'validated_at', r.validated_at,
        'first_order_number', (select order_number from orders where id = r.first_order_id),
        'validated_order_number', (select order_number from orders where id = r.validated_order_id))
        order by r.created_at desc)
        from club_referrals r join customers cc on cc.id = r.referred_id where r.referrer_id = m.customer_id), '[]'::jsonb),
    'referred_by', (select jsonb_build_object('id', r.id, 'customer_id', r.referrer_id, 'name', cc.name,
                                              'code', r.code_used, 'status', r.status)
                      from club_referrals r join customers cc on cc.id = r.referrer_id where r.referred_id = m.customer_id),
    'events', coalesce((select jsonb_agg(jsonb_build_object('kind', e.kind, 'details', e.details,
        'actor_name', e.actor_name, 'created_at', e.created_at) order by e.created_at desc)
        from (select * from club_events where customer_id = m.customer_id order by created_at desc limit 40) e), '[]'::jsonb));
end $$;

-- todas as indicações (filtro por situação)
create or replace function club_admin_referrals(p_status text default null, p_limit int default 100, p_offset int default 0)
returns jsonb language plpgsql security definer set search_path = public as $$
declare res jsonb;
begin
  if not is_admin() then raise exception 'NAO_AUTORIZADO'; end if;
  with f as (
    select r.*, a.name as referrer_name, a.phone as referrer_phone, ma.referral_code as referrer_code,
           b.name as referred_name, b.phone as referred_phone,
           (select order_number from orders where id = r.first_order_id) as first_order_number,
           (select order_number from orders where id = r.validated_order_id) as validated_order_number
      from club_referrals r
      join customers a on a.id = r.referrer_id join club_members ma on ma.customer_id = r.referrer_id
      join customers b on b.id = r.referred_id
     where p_status is null or p_status = '' or p_status = 'todas' or r.status = p_status
  )
  select jsonb_build_object('total', (select count(*) from f),
    'rows', coalesce((select jsonb_agg(jsonb_build_object(
        'id', x.id, 'status', x.status, 'flags', x.flags, 'reason', x.reason, 'channel', x.channel,
        'created_at', x.created_at, 'validated_at', x.validated_at, 'reviewed_by_name', x.reviewed_by_name,
        'referrer_id', x.referrer_id, 'referrer_name', x.referrer_name, 'referrer_phone', x.referrer_phone,
        'referrer_code', x.referrer_code, 'referred_id', x.referred_id, 'referred_name', x.referred_name,
        'referred_phone', x.referred_phone, 'first_order_number', x.first_order_number,
        'validated_order_number', x.validated_order_number) order by x.created_at desc)
      from (select * from f order by created_at desc
             limit greatest(least(coalesce(p_limit, 100), 300), 1) offset greatest(coalesce(p_offset, 0), 0)) x), '[]'::jsonb))
  into res;
  return res;
end $$;

-- ═════════════════════ 5) PERMISSÕES ═════════════════════
revoke all on function club_name_key(text) from public, anon, authenticated;
revoke all on function club_order_qualifies(orders, club_settings) from public, anon, authenticated;
revoke all on function club_sync_order(uuid) from public, anon, authenticated;
-- site (sem login)
revoke all on function club_enter(text, text) from public;
grant execute on function club_enter(text, text) to anon, authenticated;
-- admin (cada função confere is_admin())
revoke all on function club_admin_remove_stamp(uuid, text), club_admin_add_stamp(uuid, text),
  club_admin_delete_member(uuid, text), club_admin_overview(), club_admin_members(text, text, int, int),
  club_admin_member(uuid), club_admin_referrals(text, int, int) from public, anon;
grant execute on function club_admin_remove_stamp(uuid, text), club_admin_add_stamp(uuid, text),
  club_admin_delete_member(uuid, text), club_admin_overview(), club_admin_members(text, text, int, int),
  club_admin_member(uuid), club_admin_referrals(text, int, int) to authenticated;

notify pgrst, 'reload schema';

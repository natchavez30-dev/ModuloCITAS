-- =====================================================================
-- 004: los proveedores de volumen agendan por TURNO fijo
--      Mañana 9:00-13:00 y Tarde 13:00-17:00 (2 bloques seguidos cada uno).
--      Ya no hay horas de inicio flexibles que se crucen entre sí.
-- =====================================================================
alter table public.citas_config
  add column turnos_volumen smallint[] not null default '{9,13}';

-- Cuántos turnos de volumen siguen libres en el día
create or replace function public.ventanas_libres(p_fecha date, p_ignorar uuid default null) returns integer
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  v_turnos smallint[];
  t        smallint;
  n        integer := 0;
begin
  if public.dia_cerrado(p_fecha) is not null then return 0; end if;
  select turnos_volumen into v_turnos from public.citas_config;
  foreach t in array v_turnos loop
    if public.bloque_libre(p_fecha, t, p_ignorar)
       and public.bloque_libre(p_fecha, (t + 2)::smallint, p_ignorar) then
      n := n + 1;
    end if;
  end loop;
  return n;
end $$;

-- Igual que antes, y además: una cita de 2 bloques solo puede empezar en un turno
create or replace function public.conflicto_horario(
  p_fecha date, p_hora smallint, p_bloques smallint, p_ocupa_dia boolean default false, p_ignorar uuid default null
) returns text
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  v_horas  smallint[];
  v_turnos smallint[];
  k        integer;
  v_desde  integer;
  v_hasta  integer;
begin
  select horas_bloques, turnos_volumen into v_horas, v_turnos from public.citas_config;
  if not (p_hora = any (v_horas)) then return 'Horario no válido.'; end if;
  if p_bloques >= 2 and not (p_hora = any (v_turnos)) then
    return 'Los proveedores de volumen agendan por turno: mañana (9:00 a 13:00) o tarde (13:00 a 17:00).';
  end if;
  for k in 0 .. p_bloques - 1 loop
    if not ((p_hora + 2 * k) = any (v_horas)) then
      return 'Una cita de volumen necesita 2 bloques seguidos (4 horas) y a esa hora no alcanza el día.';
    end if;
  end loop;
  v_desde := case when p_ocupa_dia then 0 else p_hora end;
  v_hasta := case when p_ocupa_dia then 24 else p_hora + 2 * p_bloques end;
  if not p_ocupa_dia and exists (
       select 1 from public.bloqueos_horas b
        where b.fecha = p_fecha and b.hora::int >= v_desde and b.hora::int < v_hasta) then
    return 'Ese horario no está disponible.';
  end if;
  if exists (select 1 from public.citas c
              where c.fecha = p_fecha and c.estado <> 'cancelada' and c.id is distinct from p_ignorar
                and int4range(c.ocupa_desde::int, c.ocupa_hasta::int) && int4range(v_desde, v_hasta)) then
    return 'Ese horario ya está ocupado.';
  end if;
  return null;
end $$;

-- Reglas de agenda del proveedor (mismo contenido que 003, solo que el aviso de
-- "lunes a miércoles solo básicos" se da antes que el de turnos u horarios)
create or replace function public.citas_evaluar(
  p_proveedor    uuid,
  p_fecha        date,
  p_hora         smallint,
  p_ahora        timestamptz default now(),
  p_ignorar_cita uuid default null
) returns text
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  v_cfg  public.citas_config;
  v_prov public.perfiles;
  v_hoy  date;
  v_dow  int;
  v_bl   smallint;
  v_msg  text;
  v_n    int;
begin
  select * into v_cfg from public.citas_config;
  select * into v_prov from public.perfiles where id = p_proveedor and rol = 'proveedor' and activo;
  if not found then return 'Tu usuario no está activo como proveedor.'; end if;

  v_hoy := (p_ahora at time zone 'America/Mexico_City')::date;
  v_dow := extract(isodow from p_fecha);

  if p_fecha < v_hoy + v_cfg.dias_min_anticipacion then
    return case when v_cfg.dias_min_anticipacion = 1
                then 'Las citas se agendan con al menos 1 día de anticipación.'
                else format('Las citas se agendan con al menos %s días de anticipación.', v_cfg.dias_min_anticipacion) end;
  end if;
  if p_fecha > v_hoy + v_cfg.dias_max_anticipacion then
    return format('Solo se puede agendar con un máximo de %s días de anticipación.', v_cfg.dias_max_anticipacion);
  end if;
  if v_dow > 5 then return 'El CEDIS no recibe en fin de semana.'; end if;

  if public.dia_cerrado(p_fecha) is not null then return 'Ese día no está disponible.'; end if;

  if v_dow <= 3 and v_prov.tipo <> 'basico' then
    return 'Lunes a miércoles se reciben proveedores básicos. Tu día es jueves o viernes.';
  end if;

  v_bl := case when v_prov.tipo = 'volumen' then 2 else 1 end;
  v_msg := public.conflicto_horario(p_fecha, p_hora, v_bl, false, p_ignorar_cita);
  if v_msg is not null then return v_msg; end if;

  if v_dow <= 3 then
    select count(*) into v_n from public.citas c join public.perfiles p on p.id = c.proveedor_id
      where c.fecha = p_fecha and c.estado <> 'cancelada' and p.tipo = 'basico'
        and c.id is distinct from p_ignorar_cita;
    if v_n >= public.cupo_del_dia(p_fecha) then return 'El cupo de ese día está lleno.'; end if;
  elsif v_prov.tipo = 'volumen' then
    select count(*) into v_n from public.citas c join public.perfiles p on p.id = c.proveedor_id
      where c.fecha = p_fecha and c.estado <> 'cancelada' and p.tipo = 'volumen'
        and c.id is distinct from p_ignorar_cita;
    if v_n >= public.cupo_del_dia(p_fecha) then return 'El cupo de volumen de ese día está lleno.'; end if;
  else
    if exists (select 1 from public.citas c
               where c.proveedor_id = p_proveedor and c.estado = 'pendiente'
                 and c.id is distinct from p_ignorar_cita) then
      return 'Ya tienes una solicitud pendiente de confirmación. Espera la respuesta del CEDIS o retírala para pedir otra.';
    end if;
  end if;

  if exists (select 1 from public.citas c
             where c.proveedor_id = p_proveedor and c.fecha = p_fecha and c.estado <> 'cancelada'
               and c.id is distinct from p_ignorar_cita) then
    return 'Ya tienes una cita ese día.';
  end if;
  select count(*) into v_n from public.citas c
    where c.proveedor_id = p_proveedor and c.estado in ('confirmada', 'pendiente') and c.fecha >= v_hoy
      and c.id is distinct from p_ignorar_cita;
  if v_n >= v_cfg.max_citas_activas then
    return format('Ya tienes %s citas activas (el máximo). Espera a que se realice alguna.', v_cfg.max_citas_activas);
  end if;

  return null;
end $$;

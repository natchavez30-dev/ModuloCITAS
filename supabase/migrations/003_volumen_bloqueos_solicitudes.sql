-- =====================================================================
-- 003: volumen en 2 bloques, feriados, bloqueos del administrador y
--      solicitudes de básicos en días de volumen (con confirmación)
-- Requiere haber aplicado antes 002_enum_pendiente.sql
-- =====================================================================
create extension if not exists btree_gist with schema extensions;

-- ---------- Citas: bloques que ocupa, "ocupa todo el día" y rechazo ----------
alter table public.citas
  add column bloques    smallint not null default 1 check (bloques between 1 and 4),
  add column ocupa_dia  boolean  not null default false,
  add column rechazada  boolean  not null default false,
  add column ocupa_desde smallint generated always as ((case when ocupa_dia then 0 else hora end)::smallint) stored,
  add column ocupa_hasta smallint generated always as ((case when ocupa_dia then 24 else hora + 2 * bloques end)::smallint) stored;

-- Antes: un horario = una cita. Ahora: dos citas vigentes nunca pueden encimarse en el tiempo
-- (una cita de volumen ocupa 2 bloques seguidos; "ocupa todo el día" ocupa los 5).
drop index public.citas_horario_unico;
alter table public.citas
  add constraint citas_sin_encimar
  exclude using gist (fecha with =, int4range(ocupa_desde::int, ocupa_hasta::int) with &&)
  where (estado <> 'cancelada');

-- ---------- Feriados (bloqueados por defecto; el administrador puede abrirlos) ----------
create table public.feriados (
  fecha       date primary key,
  nombre      text not null,
  abierto     boolean not null default false,
  abierto_por uuid references public.perfiles (id),
  abierto_en  timestamptz
);
-- Días de descanso obligatorio (Ley Federal del Trabajo, art. 74) más Jueves y Viernes Santo.
insert into public.feriados (fecha, nombre) values
  ('2026-01-01', 'Año Nuevo'),
  ('2026-02-02', 'Día de la Constitución'),
  ('2026-03-16', 'Natalicio de Benito Juárez'),
  ('2026-04-02', 'Jueves Santo'),
  ('2026-04-03', 'Viernes Santo'),
  ('2026-05-01', 'Día del Trabajo'),
  ('2026-09-16', 'Día de la Independencia'),
  ('2026-11-16', 'Día de la Revolución'),
  ('2026-12-25', 'Navidad'),
  ('2027-01-01', 'Año Nuevo'),
  ('2027-02-01', 'Día de la Constitución'),
  ('2027-03-15', 'Natalicio de Benito Juárez'),
  ('2027-03-25', 'Jueves Santo'),
  ('2027-03-26', 'Viernes Santo'),
  ('2027-05-01', 'Día del Trabajo'),
  ('2027-09-16', 'Día de la Independencia'),
  ('2027-11-15', 'Día de la Revolución'),
  ('2027-12-25', 'Navidad');

-- ---------- Bloqueo de horarios sueltos de un día ----------
create table public.bloqueos_horas (
  fecha      date     not null,
  hora       smallint not null check (hora between 0 and 23),
  motivo     text     not null check (char_length(btrim(motivo)) between 3 and 200),
  creado_por uuid references public.perfiles (id),
  creado_en  timestamptz not null default now(),
  primary key (fecha, hora)
);

-- ---------- Cupo especial de un día (reemplaza el cupo normal ese día) ----------
create table public.cupos_dia (
  fecha      date primary key,
  cupo       smallint not null check (cupo between 0 and 24),
  motivo     text     not null check (char_length(btrim(motivo)) between 3 and 200),
  creado_por uuid references public.perfiles (id),
  creado_en  timestamptz not null default now()
);

-- =====================================================================
-- Funciones de apoyo (internas: no se pueden llamar desde la pantalla)
-- =====================================================================
-- Motivo por el que el día completo está cerrado (bloqueo manual o feriado sin abrir), o NULL
create or replace function public.dia_cerrado(p_fecha date) returns text
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(
    (select b.motivo from public.bloqueos b where b.fecha = p_fecha),
    (select 'Feriado: ' || f.nombre from public.feriados f where f.fecha = p_fecha and not f.abierto))
$$;

-- Cupo de proveedores del día: el especial si existe; si no, el de la configuración
create or replace function public.cupo_del_dia(p_fecha date) returns integer
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(
    (select c.cupo from public.cupos_dia c where c.fecha = p_fecha),
    case when extract(isodow from p_fecha) <= 3
         then (select max_basicos_lun_mie from public.citas_config)
         else (select max_volumen_jue_vie from public.citas_config) end)::integer
$$;

-- ¿El bloque está libre? (sin bloqueo de horario y sin cita vigente que lo cubra)
create or replace function public.bloque_libre(p_fecha date, p_hora smallint, p_ignorar uuid default null) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select not exists (select 1 from public.bloqueos_horas b where b.fecha = p_fecha and b.hora = p_hora)
     and not exists (select 1 from public.citas c
                      where c.fecha = p_fecha and c.estado <> 'cancelada' and c.id is distinct from p_ignorar
                        and int4range(c.ocupa_desde::int, c.ocupa_hasta::int) @> p_hora::int)
$$;

-- Cuántos proveedores de volumen (2 bloques seguidos) todavía caben en el día sin encimarse
create or replace function public.ventanas_libres(p_fecha date, p_ignorar uuid default null) returns integer
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  v_horas smallint[];
  h       smallint;
  n       integer := 0;
  saltar  boolean := false;
begin
  if public.dia_cerrado(p_fecha) is not null then return 0; end if;
  select horas_bloques into v_horas from public.citas_config;
  foreach h in array v_horas loop
    if saltar then saltar := false; continue; end if;
    if (h + 2) = any (v_horas) and public.bloque_libre(p_fecha, h, p_ignorar)
       and public.bloque_libre(p_fecha, (h + 2)::smallint, p_ignorar) then
      n := n + 1; saltar := true;
    end if;
  end loop;
  return n;
end $$;

-- Valida que la cita (inicio + bloques) cabe: horarios existentes, sin bloqueos y sin encimarse.
-- Devuelve NULL si cabe, o el motivo en español. No revela motivos internos de bloqueo.
create or replace function public.conflicto_horario(
  p_fecha date, p_hora smallint, p_bloques smallint, p_ocupa_dia boolean default false, p_ignorar uuid default null
) returns text
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  v_horas smallint[];
  k       integer;
  v_desde integer;
  v_hasta integer;
begin
  select horas_bloques into v_horas from public.citas_config;
  if not (p_hora = any (v_horas)) then return 'Horario no válido.'; end if;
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


create or replace function public.tg_auditar()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_actor   uuid := auth.uid();
  v_nombre  text;
  v_rol     text;
  v_new     jsonb := case when tg_op = 'DELETE' then null else to_jsonb(new) end;
  v_old     jsonb := case when tg_op = 'INSERT' then null else to_jsonb(old) end;
  v_ref     jsonb := coalesce(v_new, v_old);
  v_accion  text;
  v_resumen text;
  v_prov    text;
begin
  -- Cambios que solo tocan la fecha de actualización no se registran.
  if tg_op = 'UPDATE' and (v_old - 'actualizado_en') = (v_new - 'actualizado_en') then
    return null;
  end if;

  if v_actor is not null then
    select p.nombre, p.rol::text into v_nombre, v_rol from public.perfiles p where p.id = v_actor;
  end if;

  v_accion := tg_table_name || '_' || lower(tg_op);

  if tg_table_name = 'citas' then
    select p.nombre into v_prov from public.perfiles p where p.id = (v_ref ->> 'proveedor_id')::uuid;
    if tg_op = 'INSERT' then
      if v_new ->> 'estado' = 'pendiente' then
        v_accion  := 'cita_solicitada';
        v_resumen := format('Solicitud de cita por confirmar: %s, %s a las %s:00', v_prov, v_new ->> 'fecha', v_new ->> 'hora');
      else
        v_accion  := 'cita_creada';
        v_resumen := format('Cita creada: %s, %s a las %s:00', v_prov, v_new ->> 'fecha', v_new ->> 'hora');
      end if;
    elsif tg_op = 'UPDATE' then
      if v_old ->> 'estado' <> v_new ->> 'estado' then
        v_accion := case
                      when v_old ->> 'estado' = 'pendiente' and v_new ->> 'estado' = 'confirmada' then 'cita_aprobada'
                      when v_new ->> 'estado' = 'cancelada' and v_new ->> 'rechazada' = 'true' then 'cita_rechazada'
                      when v_new ->> 'estado' = 'cancelada'  then 'cita_cancelada'
                      when v_new ->> 'estado' = 'no_entrego' then 'cita_no_entrego'
                      else 'cita_restaurada' end;
        v_resumen := format('%s: %s, %s a las %s:00%s',
                       case v_accion
                         when 'cita_aprobada'   then 'Solicitud aprobada'
                         when 'cita_rechazada'  then 'Solicitud rechazada'
                         when 'cita_cancelada'  then 'Cita cancelada'
                         when 'cita_no_entrego' then 'Marcada como NO ENTREGÓ'
                         else 'Cita restaurada' end,
                       v_prov, v_new ->> 'fecha', v_new ->> 'hora',
                       case when v_new ->> 'motivo_cancelacion' is not null and v_new ->> 'estado' = 'cancelada'
                            then ' (motivo: ' || (v_new ->> 'motivo_cancelacion') || ')' else '' end);
      elsif v_old ->> 'ocupa_dia' <> v_new ->> 'ocupa_dia' then
        v_accion  := 'cita_ocupa_dia';
        v_resumen := format('%s: %s, %s',
                       case when v_new ->> 'ocupa_dia' = 'true' then 'La cita ocupa todo el día' else 'La cita ya no ocupa todo el día' end,
                       v_prov, v_new ->> 'fecha');
      elsif v_old ->> 'fecha' <> v_new ->> 'fecha' or v_old ->> 'hora' <> v_new ->> 'hora' then
        v_accion  := 'cita_movida';
        v_resumen := format('Cita movida: %s, de %s %s:00 a %s %s:00', v_prov,
                       v_old ->> 'fecha', v_old ->> 'hora', v_new ->> 'fecha', v_new ->> 'hora');
      else
        v_accion  := 'cita_editada';
        v_resumen := format('Datos de la cita editados: %s, %s %s:00', v_prov, v_new ->> 'fecha', v_new ->> 'hora');
      end if;
    end if;
  elsif tg_table_name = 'bloqueos' then
    v_resumen := case tg_op
                   when 'DELETE' then format('Día desbloqueado: %s', v_old ->> 'fecha')
                   else format('Día bloqueado: %s (%s)', v_new ->> 'fecha', v_new ->> 'motivo') end;
  elsif tg_table_name = 'perfiles' then
    -- Altas, ediciones y cambios propios de contraseña se guardan, pero la pantalla de la bitácora no los muestra
    -- (solo muestra "Contraseña reiniciada", que registra admin_reiniciar_password).
    v_accion := case tg_op
                  when 'INSERT' then 'perfiles_insert'
                  when 'DELETE' then 'perfiles_delete'
                  when 'UPDATE' then case when (v_old ->> 'debe_cambiar_password') = 'true' and (v_new ->> 'debe_cambiar_password') = 'false'
                                            and v_actor = (v_new ->> 'id')::uuid then 'password_propia' else 'perfiles_edicion' end end;
    v_resumen := case tg_op
                   when 'INSERT' then format('Usuario creado: %s (%s)', v_new ->> 'nombre',
                                      case v_new ->> 'rol' when 'directivo' then 'Personal ISSSTE' when 'admin' then 'Administrador'
                                        when 'admin_principal' then 'Administrador principal' else 'Proveedor' end)
                   when 'UPDATE' then case v_accion when 'password_propia' then format('Cambió su propia contraseña: %s', v_new ->> 'nombre')
                                        else format('Usuario modificado: %s', v_new ->> 'nombre') end
                   else format('Usuario eliminado: %s', v_old ->> 'nombre') end;
  elsif tg_table_name = 'citas_solicitudes' then
    v_resumen := case tg_op
                   when 'INSERT' then 'Solicitud de reprogramación creada'
                   else format('Solicitud de reprogramación: %s', v_new ->> 'estado') end;
  elsif tg_table_name = 'feriados' then
    v_accion  := case when v_new ->> 'abierto' = 'true' then 'feriado_abierto' else 'feriado_cerrado' end;
    v_resumen := format('%s: %s (%s)', case when v_new ->> 'abierto' = 'true' then 'Feriado abierto para citas' else 'Feriado cerrado' end,
                        v_new ->> 'fecha', v_new ->> 'nombre');
  elsif tg_table_name = 'bloqueos_horas' then
    v_accion  := case tg_op when 'DELETE' then 'horas_desbloqueadas' else 'horas_bloqueadas' end;
    v_resumen := case tg_op
                   when 'DELETE' then format('Horario desbloqueado: %s a las %s:00', v_old ->> 'fecha', v_old ->> 'hora')
                   else format('Horario bloqueado: %s a las %s:00 (%s)', v_new ->> 'fecha', v_new ->> 'hora', v_new ->> 'motivo') end;
  elsif tg_table_name = 'cupos_dia' then
    v_accion  := case tg_op when 'DELETE' then 'cupo_dia_quitado' else 'cupo_dia_fijado' end;
    v_resumen := case tg_op
                   when 'DELETE' then format('Cupo del día restablecido: %s', v_old ->> 'fecha')
                   else format('Cupo del día %s fijado en %s (%s)', v_new ->> 'fecha', v_new ->> 'cupo', v_new ->> 'motivo') end;
  elsif tg_table_name = 'citas_config' then
    v_resumen := 'Configuración del módulo de citas modificada';
  end if;

  insert into public.auditoria (actor_id, actor_nombre, actor_rol, accion, tabla, registro_id, resumen, antes, despues)
  values (v_actor, coalesce(v_nombre, case when v_actor is null then 'Sistema' end), v_rol,
          v_accion, tg_table_name, coalesce(v_ref ->> 'id', v_ref ->> 'fecha'), v_resumen, v_old, v_new);
  return null;
end $$;
create trigger audita_feriados after update on public.feriados
  for each row execute function public.tg_auditar();
create trigger audita_bloqueos_horas after insert or delete on public.bloqueos_horas
  for each row execute function public.tg_auditar();
create trigger audita_cupos_dia after insert or update or delete on public.cupos_dia
  for each row execute function public.tg_auditar();

-- =====================================================================
-- Reglas de negocio (reemplazan a las de 001)
-- =====================================================================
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

  -- El proveedor solo ve "no disponible": el motivo del bloqueo es interno.
  if public.dia_cerrado(p_fecha) is not null then return 'Ese día no está disponible.'; end if;

  v_bl := case when v_prov.tipo = 'volumen' then 2 else 1 end;
  v_msg := public.conflicto_horario(p_fecha, p_hora, v_bl, false, p_ignorar_cita);
  if v_msg is not null then return v_msg; end if;

  if v_dow <= 3 then
    -- Lunes a miércoles: solo proveedores básicos
    if v_prov.tipo <> 'basico' then
      return 'Lunes a miércoles se reciben proveedores básicos. Tu día es jueves o viernes.';
    end if;
    select count(*) into v_n from public.citas c join public.perfiles p on p.id = c.proveedor_id
      where c.fecha = p_fecha and c.estado <> 'cancelada' and p.tipo = 'basico'
        and c.id is distinct from p_ignorar_cita;
    if v_n >= public.cupo_del_dia(p_fecha) then return 'El cupo de ese día está lleno.'; end if;
  elsif v_prov.tipo = 'volumen' then
    -- Jueves y viernes: proveedores de volumen (máximo 2, cada uno con 2 bloques seguidos)
    select count(*) into v_n from public.citas c join public.perfiles p on p.id = c.proveedor_id
      where c.fecha = p_fecha and c.estado <> 'cancelada' and p.tipo = 'volumen'
        and c.id is distinct from p_ignorar_cita;
    if v_n >= public.cupo_del_dia(p_fecha) then return 'El cupo de volumen de ese día está lleno.'; end if;
  else
    -- Jueves y viernes, proveedor básico: es una SOLICITUD que el administrador confirma. Una a la vez.
    if exists (select 1 from public.citas c
               where c.proveedor_id = p_proveedor and c.estado = 'pendiente'
                 and c.id is distinct from p_ignorar_cita) then
      return 'Ya tienes una solicitud pendiente de confirmación. Espera la respuesta del CEDIS o retírala para pedir otra.';
    end if;
  end if;

  -- Límites por proveedor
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

-- Validación para movimientos hechos por el administrador (sí ve el motivo del bloqueo)
drop function public.citas_validar_admin(date, smallint, uuid, timestamptz);
create or replace function public.citas_validar_admin(
  p_fecha date, p_hora smallint, p_ignorar_cita uuid default null, p_ahora timestamptz default now(),
  p_bloques smallint default 1, p_ocupa_dia boolean default false
) returns text
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  v_hoy     date := (p_ahora at time zone 'America/Mexico_City')::date;
  v_cerrado text;
begin
  if p_fecha is null or p_hora is null then return 'Falta la fecha o el horario.'; end if;
  if p_fecha < v_hoy then return 'No se puede agendar en una fecha pasada.'; end if;
  if extract(isodow from p_fecha) > 5 then return 'El CEDIS no recibe en fin de semana.'; end if;
  v_cerrado := public.dia_cerrado(p_fecha);
  if v_cerrado is not null then return 'Día bloqueado: ' || v_cerrado || '. Ábrelo o desbloquéalo primero.'; end if;
  return public.conflicto_horario(p_fecha, p_hora, p_bloques, p_ocupa_dia, p_ignorar_cita);
end $$;

-- =====================================================================
-- Funciones que usan las pantallas
-- =====================================================================
drop function public.disponibilidad(date, date);
create or replace function public.disponibilidad(p_desde date, p_hasta date)
returns table (fecha date, hora smallint, estado text, motivo text, cita_id uuid,
               es_mia boolean, proveedor text, proveedor_tipo text,
               cita_estado text, continuacion boolean, ocupa_dia boolean, bloques smallint)
language plpgsql stable security definer set search_path = public, pg_temp as $$
#variable_conflict use_column
declare
  v_rol    public.rol_usuario := public.mi_rol();
  v_cfg    public.citas_config;
  v_mi_bl  smallint := 1;
  d        date;
  h        smallint;
  v_c      public.citas;
  v_cerr   text;
  v_hmot   text;
  v_mot    text;
  v_nom    text;
  v_tip    text;
begin
  if v_rol is null then raise exception 'No autorizado' using errcode = '42501'; end if;
  if p_desde is null or p_hasta is null or p_hasta < p_desde or p_hasta - p_desde > 62 then
    raise exception 'Rango de fechas no válido' using errcode = 'P0001';
  end if;
  select * into v_cfg from public.citas_config;
  if v_rol = 'proveedor' then
    select case when p.tipo = 'volumen' then 2 else 1 end into v_mi_bl from public.perfiles p where p.id = auth.uid();
  end if;

  for d in select g::date from generate_series(p_desde, p_hasta, interval '1 day') g loop
    continue when extract(isodow from d) > 5;
    v_cerr := public.dia_cerrado(d);
    foreach h in array v_cfg.horas_bloques loop
      select * into v_c from public.citas c
       where c.fecha = d and c.estado <> 'cancelada' and int4range(c.ocupa_desde::int, c.ocupa_hasta::int) @> h::int
       limit 1;
      if found then
        if v_rol = 'proveedor' then
          if v_c.proveedor_id = auth.uid() then
            return query select d, h, 'ocupado'::text, null::text, v_c.id, true, null::text, null::text,
                                v_c.estado::text, (v_c.hora <> h), v_c.ocupa_dia, v_c.bloques;
          else
            return query select d, h, 'ocupado'::text, null::text, null::uuid, false, null::text, null::text,
                                null::text, (v_c.hora <> h), v_c.ocupa_dia, v_c.bloques;
          end if;
        else
          select p.nombre, p.tipo::text into v_nom, v_tip from public.perfiles p where p.id = v_c.proveedor_id;
          return query select d, h, 'ocupado'::text, null::text, v_c.id, false, v_nom, v_tip,
                              v_c.estado::text, (v_c.hora <> h), v_c.ocupa_dia, v_c.bloques;
        end if;
        continue;
      end if;

      v_hmot := null;
      if v_cerr is null then
        select b.motivo into v_hmot from public.bloqueos_horas b where b.fecha = d and b.hora = h;
      end if;
      if v_cerr is not null or v_hmot is not null then
        -- Los proveedores solo ven "bloqueado"; el motivo es solo para el personal.
        return query select d, h, 'bloqueado'::text,
                            case when v_rol = 'proveedor' then null else coalesce(v_cerr, v_hmot) end,
                            null::uuid, false, null::text, null::text, null::text, false, false, 1::smallint;
      elsif v_rol = 'proveedor' then
        v_mot := public.citas_evaluar(auth.uid(), d, h);
        return query select d, h, case when v_mot is null then 'libre' else 'no_disponible' end::text,
                            v_mot, null::uuid, false, null::text, null::text, null::text, false, false, v_mi_bl;
      else
        return query select d, h, 'libre'::text, null::text, null::uuid, false, null::text, null::text,
                            null::text, false, false, 1::smallint;
      end if;
    end loop;
  end loop;
end $$;

create or replace function public.agendar_cita(
  p_fecha date, p_hora smallint,
  p_pedido text default null, p_cajas integer default null, p_tarimas integer default null,
  p_tipo_unidad text default null, p_placas text default null, p_chofer text default null,
  p_telefono_chofer text default null, p_notas text default null
) returns public.citas
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_motivo text;
  v_cita   public.citas;
  v_tipo   public.tipo_proveedor;
  v_estado public.estado_cita;
begin
  perform public.exigir_rol('proveedor');
  if p_fecha is null or p_hora is null then
    raise exception 'Elige una fecha y un horario.' using errcode = 'P0001';
  end if;
  -- Candado 1 (por proveedor) y candado 2 (por día): siempre en este orden para evitar bloqueos mutuos.
  perform pg_advisory_xact_lock(hashtext('citas_proveedor'), hashtext(auth.uid()::text));
  perform pg_advisory_xact_lock(hashtext('citas'), (p_fecha - date '2000-01-01'));
  v_motivo := public.citas_evaluar(auth.uid(), p_fecha, p_hora);
  if v_motivo is not null then
    raise exception '%', v_motivo using errcode = 'P0001';
  end if;
  select tipo into v_tipo from public.perfiles where id = auth.uid();
  -- Un básico que pide jueves o viernes queda PENDIENTE hasta que un administrador lo confirme.
  v_estado := case when v_tipo = 'basico' and extract(isodow from p_fecha) >= 4 then 'pendiente' else 'confirmada' end;
  begin
    insert into public.citas (proveedor_id, fecha, hora, bloques, estado, pedido, cajas, tarimas, tipo_unidad, placas,
                              chofer, telefono_chofer, notas, creado_por)
    values (auth.uid(), p_fecha, p_hora, case when v_tipo = 'volumen' then 2 else 1 end, v_estado,
            nullif(btrim(p_pedido), ''), p_cajas, p_tarimas,
            nullif(btrim(p_tipo_unidad), ''), nullif(btrim(p_placas), ''), nullif(btrim(p_chofer), ''),
            nullif(btrim(p_telefono_chofer), ''), nullif(btrim(p_notas), ''), auth.uid())
    returning * into v_cita;
  exception when unique_violation or exclusion_violation then
    raise exception 'Ese horario acaba de ser ocupado. Elige otro.' using errcode = 'P0001';
  end;
  return v_cita;
end $$;

create or replace function public.admin_crear_cita(
  p_proveedor uuid, p_fecha date, p_hora smallint,
  p_pedido text default null, p_cajas integer default null, p_tarimas integer default null,
  p_tipo_unidad text default null, p_placas text default null, p_chofer text default null,
  p_telefono_chofer text default null, p_notas text default null
) returns public.citas
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_motivo text;
  v_cita   public.citas;
  v_tipo   public.tipo_proveedor;
  v_bl     smallint;
begin
  perform public.exigir_rol('admin_principal', 'admin');
  select tipo into v_tipo from public.perfiles where id = p_proveedor and rol = 'proveedor' and activo;
  if not found then
    raise exception 'Proveedor no válido.' using errcode = 'P0001';
  end if;
  v_bl := case when v_tipo = 'volumen' then 2 else 1 end;
  perform pg_advisory_xact_lock(hashtext('citas'), (p_fecha - date '2000-01-01'));
  v_motivo := public.citas_validar_admin(p_fecha, p_hora, null, now(), v_bl, false);
  if v_motivo is not null then raise exception '%', v_motivo using errcode = 'P0001'; end if;
  begin
    insert into public.citas (proveedor_id, fecha, hora, bloques, pedido, cajas, tarimas, tipo_unidad, placas,
                              chofer, telefono_chofer, notas, creado_por)
    values (p_proveedor, p_fecha, p_hora, v_bl, nullif(btrim(p_pedido), ''), p_cajas, p_tarimas,
            nullif(btrim(p_tipo_unidad), ''), nullif(btrim(p_placas), ''), nullif(btrim(p_chofer), ''),
            nullif(btrim(p_telefono_chofer), ''), nullif(btrim(p_notas), ''), auth.uid())
    returning * into v_cita;
  exception when unique_violation or exclusion_violation then
    raise exception 'No se pudo crear: el horario está ocupado o el proveedor ya tiene cita ese día.' using errcode = 'P0001';
  end;
  return v_cita;
end $$;

create or replace function public.admin_mover_cita(p_cita uuid, p_fecha date, p_hora smallint)
returns public.citas
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_c      public.citas;
  v_motivo text;
begin
  perform public.exigir_rol('admin_principal', 'admin');
  select * into v_c from public.citas where id = p_cita for update;
  if not found then raise exception 'La cita no existe.' using errcode = 'P0001'; end if;
  if v_c.estado <> 'confirmada' then
    raise exception 'Solo se pueden mover citas confirmadas.' using errcode = 'P0001';
  end if;
  perform pg_advisory_xact_lock(hashtext('citas'), (p_fecha - date '2000-01-01'));
  v_motivo := public.citas_validar_admin(p_fecha, p_hora, p_cita, now(), v_c.bloques, v_c.ocupa_dia);
  if v_motivo is not null then raise exception '%', v_motivo using errcode = 'P0001'; end if;
  begin
    update public.citas set fecha = p_fecha, hora = p_hora where id = p_cita returning * into v_c;
  exception when unique_violation or exclusion_violation then
    raise exception 'No se pudo mover: el proveedor ya tiene otra cita ese día o el horario se ocupó.' using errcode = 'P0001';
  end;
  update public.citas_solicitudes
     set estado = 'atendida', resuelta_en = now(), resuelta_por = auth.uid(), respuesta = coalesce(respuesta, 'Cita reprogramada')
   where cita_id = p_cita and estado = 'pendiente';
  return v_c;
end $$;

-- ---------- Confirmar o rechazar la solicitud de un básico en día de volumen ----------
create or replace function public.admin_resolver_cita(
  p_cita uuid, p_aprobar boolean, p_motivo text default null, p_forzar boolean default false
) returns public.citas
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_c      public.citas;
  v_hoy    date := (now() at time zone 'America/Mexico_City')::date;
  v_cerr   text;
  v_vol    integer;
  v_falta  integer;
  v_cabrian integer;
  v_ahora  integer;
begin
  perform public.exigir_rol('admin_principal', 'admin');
  select * into v_c from public.citas where id = p_cita for update;
  if not found or v_c.estado <> 'pendiente' then
    raise exception 'Esa solicitud ya fue resuelta o no existe.' using errcode = 'P0001';
  end if;
  perform pg_advisory_xact_lock(hashtext('citas'), (v_c.fecha - date '2000-01-01'));

  if p_aprobar then
    if v_c.fecha < v_hoy then
      raise exception 'La fecha de esa solicitud ya pasó. Recházala.' using errcode = 'P0001';
    end if;
    v_cerr := public.dia_cerrado(v_c.fecha);
    if v_cerr is not null then
      raise exception 'Ese día ahora está bloqueado (%). Rechaza la solicitud o desbloquea el día primero.', v_cerr using errcode = 'P0001';
    end if;
    if not p_forzar then
      -- ¿Esta aprobación le quita lugar a los proveedores de volumen del día?
      select count(*) into v_vol from public.citas c join public.perfiles p on p.id = c.proveedor_id
        where c.fecha = v_c.fecha and c.estado <> 'cancelada' and p.tipo = 'volumen';
      v_falta   := greatest(public.cupo_del_dia(v_c.fecha) - v_vol, 0);
      v_ahora   := public.ventanas_libres(v_c.fecha);
      v_cabrian := public.ventanas_libres(v_c.fecha, p_cita);
      if v_falta > 0 and v_ahora < least(v_falta, v_cabrian) then
        raise exception 'AVISO|Si confirmas este horario, ese día ya no habrá espacio para % proveedor(es) de volumen (cada uno ocupa 2 bloques seguidos).',
          least(v_falta, v_cabrian) - v_ahora using errcode = 'P0001';
      end if;
    end if;
    update public.citas set estado = 'confirmada' where id = p_cita returning * into v_c;
  else
    update public.citas set estado = 'cancelada', rechazada = true, motivo_cancelacion = nullif(btrim(p_motivo), '')
     where id = p_cita returning * into v_c;
  end if;
  return v_c;
end $$;

-- El proveedor puede retirar su propia solicitud pendiente
create or replace function public.cancelar_solicitud_propia(p_cita uuid)
returns public.citas
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_c public.citas;
begin
  perform public.exigir_rol('proveedor');
  update public.citas set estado = 'cancelada', motivo_cancelacion = 'Solicitud retirada por el proveedor'
   where id = p_cita and proveedor_id = auth.uid() and estado = 'pendiente' returning * into v_c;
  if not found then raise exception 'No hay una solicitud pendiente que retirar.' using errcode = 'P0001'; end if;
  return v_c;
end $$;

-- ---------- Bloqueos del administrador ----------
-- Si ya hay citas en lo que se quiere bloquear, avisa (HAY_CITAS|n|texto) y el administrador decide:
-- primero moverlas/cancelarlas, o bloquear de todos modos respetando las que ya existen (p_forzar).
drop function public.admin_bloquear_dia(date, text);
create or replace function public.admin_bloquear_dia(p_fecha date, p_motivo text, p_forzar boolean default false)
returns public.bloqueos
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_b   public.bloqueos;
  v_n   int;
  v_hoy date := (now() at time zone 'America/Mexico_City')::date;
begin
  perform public.exigir_rol('admin_principal', 'admin');
  if p_fecha is null or p_fecha < v_hoy then raise exception 'Elige una fecha de hoy en adelante.' using errcode = 'P0001'; end if;
  perform pg_advisory_xact_lock(hashtext('citas'), (p_fecha - date '2000-01-01'));
  select count(*) into v_n from public.citas where fecha = p_fecha and estado in ('confirmada', 'pendiente');
  if v_n > 0 and not p_forzar then
    raise exception 'HAY_CITAS|%|Ese día tiene % cita(s) agendada(s).', v_n, v_n using errcode = 'P0001';
  end if;
  begin
    insert into public.bloqueos (fecha, motivo, creado_por) values (p_fecha, btrim(p_motivo), auth.uid()) returning * into v_b;
  exception
    when unique_violation then raise exception 'Ese día ya está bloqueado.' using errcode = 'P0001';
    when check_violation then raise exception 'Escribe el motivo (mínimo 3 caracteres).' using errcode = 'P0001';
  end;
  return v_b;
end $$;

create or replace function public.admin_bloquear_horas(p_fecha date, p_horas smallint[], p_motivo text, p_forzar boolean default false)
returns integer
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_cfg public.citas_config;
  v_n   int;
  h     smallint;
  v_hoy date := (now() at time zone 'America/Mexico_City')::date;
begin
  perform public.exigir_rol('admin_principal', 'admin');
  if p_fecha is null or p_fecha < v_hoy then raise exception 'Elige una fecha de hoy en adelante.' using errcode = 'P0001'; end if;
  if p_horas is null or cardinality(p_horas) = 0 then raise exception 'Elige al menos un horario.' using errcode = 'P0001'; end if;
  select * into v_cfg from public.citas_config;
  if exists (select 1 from unnest(p_horas) x where x is null or not (x = any (v_cfg.horas_bloques))) then
    raise exception 'Alguno de los horarios no es válido.' using errcode = 'P0001';
  end if;
  perform pg_advisory_xact_lock(hashtext('citas'), (p_fecha - date '2000-01-01'));
  select count(*) into v_n from public.citas c
   where c.fecha = p_fecha and c.estado in ('confirmada', 'pendiente')
     and exists (select 1 from unnest(p_horas) x where int4range(c.ocupa_desde::int, c.ocupa_hasta::int) @> x::int);
  if v_n > 0 and not p_forzar then
    raise exception 'HAY_CITAS|%|En esos horarios hay % cita(s) agendada(s).', v_n, v_n using errcode = 'P0001';
  end if;
  if length(btrim(coalesce(p_motivo, ''))) < 3 then raise exception 'Escribe el motivo (mínimo 3 caracteres).' using errcode = 'P0001'; end if;
  foreach h in array p_horas loop
    insert into public.bloqueos_horas (fecha, hora, motivo, creado_por) values (p_fecha, h, btrim(p_motivo), auth.uid())
    on conflict (fecha, hora) do update set motivo = excluded.motivo, creado_por = excluded.creado_por;
  end loop;
  return cardinality(p_horas);
end $$;

create or replace function public.admin_desbloquear_horas(p_fecha date, p_horas smallint[])
returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform public.exigir_rol('admin_principal', 'admin');
  delete from public.bloqueos_horas where fecha = p_fecha and hora = any (p_horas);
end $$;

create or replace function public.admin_fijar_cupo_dia(p_fecha date, p_cupo smallint, p_motivo text, p_forzar boolean default false)
returns public.cupos_dia
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_r   public.cupos_dia;
  v_n   int;
  v_hoy date := (now() at time zone 'America/Mexico_City')::date;
begin
  perform public.exigir_rol('admin_principal', 'admin');
  if p_fecha is null or p_fecha < v_hoy then raise exception 'Elige una fecha de hoy en adelante.' using errcode = 'P0001'; end if;
  if extract(isodow from p_fecha) > 5 then raise exception 'El CEDIS no recibe en fin de semana.' using errcode = 'P0001'; end if;
  if p_cupo is null or p_cupo < 0 or p_cupo > 24 then raise exception 'El cupo debe estar entre 0 y 24.' using errcode = 'P0001'; end if;
  perform pg_advisory_xact_lock(hashtext('citas'), (p_fecha - date '2000-01-01'));
  select count(*) into v_n from public.citas c join public.perfiles p on p.id = c.proveedor_id
   where c.fecha = p_fecha and c.estado in ('confirmada', 'pendiente')
     and p.tipo = case when extract(isodow from p_fecha) <= 3 then 'basico'::public.tipo_proveedor else 'volumen'::public.tipo_proveedor end;
  if v_n > p_cupo and not p_forzar then
    raise exception 'HAY_CITAS|%|Ese día ya tiene % cita(s) del tipo que cuenta para el cupo.', v_n, v_n using errcode = 'P0001';
  end if;
  begin
    insert into public.cupos_dia (fecha, cupo, motivo, creado_por) values (p_fecha, p_cupo, btrim(p_motivo), auth.uid())
    on conflict (fecha) do update set cupo = excluded.cupo, motivo = excluded.motivo, creado_por = excluded.creado_por
    returning * into v_r;
  exception when check_violation then
    raise exception 'Escribe el motivo (mínimo 3 caracteres).' using errcode = 'P0001';
  end;
  return v_r;
end $$;

create or replace function public.admin_quitar_cupo_dia(p_fecha date)
returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform public.exigir_rol('admin_principal', 'admin');
  delete from public.cupos_dia where fecha = p_fecha;
end $$;

create or replace function public.admin_abrir_feriado(p_fecha date)
returns public.feriados
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_f public.feriados;
begin
  perform public.exigir_rol('admin_principal', 'admin');
  update public.feriados set abierto = true, abierto_por = auth.uid(), abierto_en = now()
   where fecha = p_fecha and not abierto returning * into v_f;
  if not found then raise exception 'Ese día no es un feriado cerrado.' using errcode = 'P0001'; end if;
  return v_f;
end $$;

create or replace function public.admin_cerrar_feriado(p_fecha date, p_forzar boolean default false)
returns public.feriados
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_f public.feriados;
  v_n int;
begin
  perform public.exigir_rol('admin_principal', 'admin');
  perform pg_advisory_xact_lock(hashtext('citas'), (p_fecha - date '2000-01-01'));
  select count(*) into v_n from public.citas where fecha = p_fecha and estado in ('confirmada', 'pendiente');
  if v_n > 0 and not p_forzar then
    raise exception 'HAY_CITAS|%|Ese día tiene % cita(s) agendada(s).', v_n, v_n using errcode = 'P0001';
  end if;
  update public.feriados set abierto = false, abierto_por = null, abierto_en = null
   where fecha = p_fecha and abierto returning * into v_f;
  if not found then raise exception 'Ese feriado ya está cerrado.' using errcode = 'P0001'; end if;
  return v_f;
end $$;

-- Marca que una cita (por ejemplo, un proveedor de volumen con 4 tráileres) ocupa TODO el día
create or replace function public.admin_marcar_ocupa_dia(p_cita uuid, p_valor boolean)
returns public.citas
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_c public.citas;
begin
  perform public.exigir_rol('admin_principal', 'admin');
  select * into v_c from public.citas where id = p_cita for update;
  if not found or v_c.estado not in ('confirmada', 'pendiente') then
    raise exception 'Solo se puede marcar una cita confirmada o por confirmar.' using errcode = 'P0001';
  end if;
  perform pg_advisory_xact_lock(hashtext('citas'), (v_c.fecha - date '2000-01-01'));
  begin
    update public.citas set ocupa_dia = p_valor where id = p_cita returning * into v_c;
  exception when exclusion_violation then
    raise exception 'No se puede: ese día ya hay otras citas o solicitudes. Muévelas o cancélalas primero.' using errcode = 'P0001';
  end;
  return v_c;
end $$;

-- El reporte solo suma cajas y tarimas de citas confirmadas o que no entregaron (no solicitudes ni canceladas)
create or replace function public.reporte_proveedores(p_desde date, p_hasta date)
returns table (proveedor_id uuid, proveedor text, num_prov text, comprador text, tipo_entrega text, tipo text, confirmadas bigint,
               no_entrego bigint, canceladas bigint, cajas bigint, tarimas bigint)
language plpgsql stable security definer set search_path = public, pg_temp as $$
#variable_conflict use_column
begin
  perform public.exigir_rol('admin_principal', 'admin', 'directivo');
  if p_desde is null or p_hasta is null or p_hasta < p_desde or p_hasta - p_desde > 366 then
    raise exception 'Rango de fechas no válido' using errcode = 'P0001';
  end if;
  return query
    select p.id, p.nombre, p.num_prov, p.comprador, p.tipo_entrega, p.tipo::text,
           count(*) filter (where c.estado = 'confirmada'),
           count(*) filter (where c.estado = 'no_entrego'),
           count(*) filter (where c.estado = 'cancelada'),
           coalesce(sum(c.cajas) filter (where c.estado in ('confirmada', 'no_entrego')), 0)::bigint,
           coalesce(sum(c.tarimas) filter (where c.estado in ('confirmada', 'no_entrego')), 0)::bigint
      from public.citas c join public.perfiles p on p.id = c.proveedor_id
     where c.fecha between p_desde and p_hasta
     group by p.id, p.nombre, p.num_prov, p.comprador, p.tipo_entrega, p.tipo
     order by p.nombre;
end $$;

-- =====================================================================
-- Seguridad de lo nuevo
-- =====================================================================
alter table public.feriados       enable row level security;
alter table public.bloqueos_horas enable row level security;
alter table public.cupos_dia      enable row level security;

-- Los motivos de bloqueo son internos: solo el personal los lee. El proveedor ve "no disponible" vía disponibilidad().
drop policy bloqueos_ver on public.bloqueos;
create policy bloqueos_ver on public.bloqueos for select to authenticated
  using (public.mi_rol() in ('admin_principal', 'admin', 'directivo'));
create policy feriados_ver on public.feriados for select to authenticated
  using (public.mi_rol() in ('admin_principal', 'admin', 'directivo'));
create policy bloqueos_horas_ver on public.bloqueos_horas for select to authenticated
  using (public.mi_rol() in ('admin_principal', 'admin', 'directivo'));
create policy cupos_dia_ver on public.cupos_dia for select to authenticated
  using (public.mi_rol() in ('admin_principal', 'admin', 'directivo'));

revoke all on public.feriados, public.bloqueos_horas, public.cupos_dia from public, anon, authenticated;
grant select on public.feriados, public.bloqueos_horas, public.cupos_dia to authenticated;

-- Funciones internas: nadie las llama desde la pantalla
revoke all on function public.dia_cerrado(date), public.cupo_del_dia(date), public.bloque_libre(date, smallint, uuid),
  public.ventanas_libres(date, uuid), public.conflicto_horario(date, smallint, smallint, boolean, uuid),
  public.citas_validar_admin(date, smallint, uuid, timestamptz, smallint, boolean)
  from public, anon, authenticated;

-- Funciones nuevas o cambiadas que sí usa la pantalla
revoke all on function
  public.disponibilidad(date, date),
  public.admin_resolver_cita(uuid, boolean, text, boolean),
  public.cancelar_solicitud_propia(uuid),
  public.admin_bloquear_dia(date, text, boolean),
  public.admin_bloquear_horas(date, smallint[], text, boolean),
  public.admin_desbloquear_horas(date, smallint[]),
  public.admin_fijar_cupo_dia(date, smallint, text, boolean),
  public.admin_quitar_cupo_dia(date),
  public.admin_abrir_feriado(date),
  public.admin_cerrar_feriado(date, boolean),
  public.admin_marcar_ocupa_dia(uuid, boolean)
  from public, anon, authenticated;
grant execute on function
  public.disponibilidad(date, date),
  public.admin_resolver_cita(uuid, boolean, text, boolean),
  public.cancelar_solicitud_propia(uuid),
  public.admin_bloquear_dia(date, text, boolean),
  public.admin_bloquear_horas(date, smallint[], text, boolean),
  public.admin_desbloquear_horas(date, smallint[]),
  public.admin_fijar_cupo_dia(date, smallint, text, boolean),
  public.admin_quitar_cupo_dia(date),
  public.admin_abrir_feriado(date),
  public.admin_cerrar_feriado(date, boolean),
  public.admin_marcar_ocupa_dia(uuid, boolean)
  to authenticated;

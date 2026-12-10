-- =====================================================================
-- Módulo de Citas CEDIS (SUPERISSSTE) — Migración 001
-- Pegar completo en Supabase > SQL Editor y ejecutar UNA sola vez.
--
-- Principios de seguridad:
--  * Los usuarios NO escriben directo en las tablas: todo pasa por funciones
--    que validan rol, reglas de negocio y horario en el servidor.
--  * Row Level Security (RLS) activo en todas las tablas.
--  * Bitácora (auditoría) automática e inmodificable.
--  * Un usuario con contraseña temporal no puede leer ni hacer nada hasta
--    cambiarla (lo exige la base de datos, no solo la pantalla).
-- =====================================================================

-- ---------- Tipos ----------
create type public.rol_usuario as enum ('admin_principal', 'admin', 'proveedor', 'directivo');
create type public.tipo_proveedor as enum ('basico', 'volumen');
create type public.estado_cita as enum ('confirmada', 'cancelada', 'no_entrego');
create type public.estado_solicitud as enum ('pendiente', 'atendida', 'rechazada');

-- ---------- Perfiles (usuarios del sistema; compartido con futuros módulos) ----------
create table public.perfiles (
  id                    uuid primary key references auth.users (id) on delete cascade,
  rol                   public.rol_usuario not null,
  nombre                text not null check (char_length(btrim(nombre)) between 2 and 120),
  tipo                  public.tipo_proveedor,
  correo_contacto       text check (correo_contacto is null or (char_length(correo_contacto) <= 160 and correo_contacto ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$')),
  telefono              text check (telefono is null or char_length(telefono) <= 30),
  activo                boolean not null default true,
  debe_cambiar_password boolean not null default true,
  creado_en             timestamptz not null default now(),
  actualizado_en        timestamptz not null default now(),
  -- Personal: nombre de usuario con el que inicia sesión (el correo es opcional)
  usuario               text check (usuario is null or usuario ~ '^[a-z0-9][a-z0-9._-]{2,39}$'),
  -- Proveedores: datos del catálogo
  num_prov              text check (num_prov is null or char_length(num_prov) between 1 and 20),
  comprador             text check (comprador is null or char_length(comprador) <= 120),
  tipo_entrega          text check (tipo_entrega is null or char_length(tipo_entrega) <= 80),
  constraint tipo_solo_proveedores check ((rol = 'proveedor') = (tipo is not null)),
  constraint personal_con_usuario check (rol = 'proveedor' or usuario is not null),
  constraint datos_por_rol check (
    (rol = 'proveedor' and usuario is null) or (rol <> 'proveedor' and num_prov is null and comprador is null and tipo_entrega is null))
);
create unique index perfiles_nombre_unico on public.perfiles (lower(btrim(nombre)));
-- El personal (administradores y personal ISSSTE) inicia sesión con su usuario (o con su correo, si lo tiene): no se pueden repetir.
create unique index perfiles_correo_personal_unico on public.perfiles (lower(correo_contacto)) where rol <> 'proveedor';
create unique index perfiles_usuario_unico on public.perfiles (lower(usuario)) where usuario is not null;
create unique index perfiles_num_prov_unico on public.perfiles (lower(btrim(num_prov))) where num_prov is not null;
-- Solo puede existir UN administrador principal
create unique index perfiles_un_solo_principal on public.perfiles (rol) where rol = 'admin_principal';

-- ---------- Configuración del módulo de citas (una sola fila) ----------
create table public.citas_config (
  id                       boolean primary key default true check (id),
  horas_bloques            smallint[] not null default '{9,11,13,15,17}',
  max_basicos_lun_mie      smallint not null default 5  check (max_basicos_lun_mie between 1 and 24),
  max_volumen_jue_vie      smallint not null default 2  check (max_volumen_jue_vie between 1 and 24),
  dias_min_anticipacion    smallint not null default 1  check (dias_min_anticipacion between 0 and 30),
  dias_max_anticipacion    smallint not null default 14 check (dias_max_anticipacion between 1 and 60),
  hora_liberacion_basicos  smallint not null default 15 check (hora_liberacion_basicos between 0 and 23),
  max_citas_activas        smallint not null default 3  check (max_citas_activas between 1 and 20),
  actualizado_en           timestamptz not null default now(),
  check (dias_min_anticipacion <= dias_max_anticipacion)
);
insert into public.citas_config default values;

-- ---------- Días bloqueados ----------
create table public.bloqueos (
  fecha      date primary key,
  motivo     text not null check (char_length(btrim(motivo)) between 3 and 200),
  creado_por uuid references public.perfiles (id),
  creado_en  timestamptz not null default now()
);

-- ---------- Citas ----------
create table public.citas (
  id                 uuid primary key default gen_random_uuid(),
  proveedor_id       uuid not null references public.perfiles (id),
  fecha              date not null,
  hora               smallint not null check (hora between 0 and 23),
  estado             public.estado_cita not null default 'confirmada',
  pedido             text check (char_length(pedido) <= 120),
  cajas              integer check (cajas is null or cajas between 0 and 1000000),
  tarimas            integer check (tarimas is null or tarimas between 0 and 100000),
  tipo_unidad        text check (char_length(tipo_unidad) <= 80),
  placas             text check (char_length(placas) <= 20),
  chofer             text check (char_length(chofer) <= 120),
  telefono_chofer    text check (char_length(telefono_chofer) <= 30),
  notas              text check (char_length(notas) <= 500),
  motivo_cancelacion text check (char_length(motivo_cancelacion) <= 300),
  creado_por         uuid references public.perfiles (id),
  creado_en          timestamptz not null default now(),
  actualizado_en     timestamptz not null default now()
);
-- Un horario no puede tener dos citas vigentes (se recibe un proveedor a la vez).
create unique index citas_horario_unico on public.citas (fecha, hora) where estado <> 'cancelada';
-- Máximo una cita por proveedor por día.
create unique index citas_proveedor_dia_unico on public.citas (proveedor_id, fecha) where estado <> 'cancelada';
create index citas_fecha_idx on public.citas (fecha);
create index citas_proveedor_idx on public.citas (proveedor_id, fecha);

-- ---------- Solicitudes de reprogramación ----------
create table public.citas_solicitudes (
  id              uuid primary key default gen_random_uuid(),
  cita_id         uuid not null references public.citas (id),
  proveedor_id    uuid not null references public.perfiles (id),
  motivo          text not null check (char_length(btrim(motivo)) between 3 and 500),
  fecha_preferida date,
  estado          public.estado_solicitud not null default 'pendiente',
  respuesta       text check (char_length(respuesta) <= 500),
  creada_en       timestamptz not null default now(),
  resuelta_en     timestamptz,
  resuelta_por    uuid references public.perfiles (id)
);
create unique index solicitudes_una_pendiente on public.citas_solicitudes (cita_id) where estado = 'pendiente';

-- ---------- Bitácora (auditoría) ----------
create table public.auditoria (
  id           bigint generated always as identity primary key,
  ocurrido_en  timestamptz not null default now(),
  actor_id     uuid,
  actor_nombre text,
  actor_rol    text,
  accion       text not null,
  tabla        text not null,
  registro_id  text,
  resumen      text,
  antes        jsonb,
  despues      jsonb
);
create index auditoria_fecha_idx on public.auditoria (ocurrido_en desc);

-- ---------- Intentos de login (lo usa solo la Edge Function con service_role) ----------
create table public.login_intentos (
  clave           text primary key,
  fallidos        integer not null default 0,
  bloqueado_hasta timestamptz,
  ultimo_intento  timestamptz not null default now()
);

-- =====================================================================
-- Funciones auxiliares de identidad
-- =====================================================================
create or replace function public.mi_rol()
returns public.rol_usuario
language sql stable security definer set search_path = public, pg_temp as $$
  select rol from public.perfiles
  where id = auth.uid() and activo and not debe_cambiar_password
$$;

create or replace function public.exigir_rol(variadic p_roles public.rol_usuario[])
returns public.rol_usuario
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v public.rol_usuario := public.mi_rol();
begin
  if v is null or not (v = any (p_roles)) then
    raise exception 'No autorizado' using errcode = '42501';
  end if;
  return v;
end $$;

-- =====================================================================
-- Triggers: fecha de actualización, bitácora e inmutabilidad de la bitácora
-- =====================================================================
create or replace function public.tg_actualizado()
returns trigger language plpgsql as $$
begin
  new.actualizado_en := now();
  return new;
end $$;

create trigger perfiles_actualizado before update on public.perfiles
  for each row execute function public.tg_actualizado();
create trigger citas_actualizado before update on public.citas
  for each row execute function public.tg_actualizado();
create trigger config_actualizado before update on public.citas_config
  for each row execute function public.tg_actualizado();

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
      v_accion  := 'cita_creada';
      v_resumen := format('Cita creada: %s, %s a las %s:00', v_prov, v_new ->> 'fecha', v_new ->> 'hora');
    elsif tg_op = 'UPDATE' then
      if v_old ->> 'estado' <> v_new ->> 'estado' then
        v_accion := case v_new ->> 'estado'
                      when 'cancelada'  then 'cita_cancelada'
                      when 'no_entrego' then 'cita_no_entrego'
                      else 'cita_restaurada' end;
        v_resumen := format('%s: %s, %s a las %s:00%s',
                       case v_new ->> 'estado'
                         when 'cancelada'  then 'Cita cancelada'
                         when 'no_entrego' then 'Marcada como NO ENTREGÓ'
                         else 'Cita restaurada' end,
                       v_prov, v_new ->> 'fecha', v_new ->> 'hora',
                       case when v_new ->> 'motivo_cancelacion' is not null and v_new ->> 'estado' = 'cancelada'
                            then ' (motivo: ' || (v_new ->> 'motivo_cancelacion') || ')' else '' end);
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
  elsif tg_table_name = 'citas_config' then
    v_resumen := 'Configuración del módulo de citas modificada';
  end if;

  insert into public.auditoria (actor_id, actor_nombre, actor_rol, accion, tabla, registro_id, resumen, antes, despues)
  values (v_actor, coalesce(v_nombre, case when v_actor is null then 'Sistema' end), v_rol,
          v_accion, tg_table_name, coalesce(v_ref ->> 'id', v_ref ->> 'fecha'), v_resumen, v_old, v_new);
  return null;
end $$;

create trigger audita_citas after insert or update or delete on public.citas
  for each row execute function public.tg_auditar();
create trigger audita_perfiles after insert or update or delete on public.perfiles
  for each row execute function public.tg_auditar();
create trigger audita_bloqueos after insert or update or delete on public.bloqueos
  for each row execute function public.tg_auditar();
create trigger audita_solicitudes after insert or update or delete on public.citas_solicitudes
  for each row execute function public.tg_auditar();
create trigger audita_config after update on public.citas_config
  for each row execute function public.tg_auditar();

create or replace function public.tg_auditoria_inmutable()
returns trigger language plpgsql as $$
begin
  raise exception 'La bitácora no se puede modificar ni borrar' using errcode = '42501';
end $$;
create trigger auditoria_sin_cambios before update or delete on public.auditoria
  for each row execute function public.tg_auditoria_inmutable();

-- =====================================================================
-- Reglas de negocio (una sola función decide si un proveedor puede agendar)
-- Devuelve NULL si se puede, o el motivo en español si no.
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
  v_cfg     public.citas_config;
  v_prov    public.perfiles;
  v_hoy     date;
  v_dow     int;
  v_bloqueo text;
  v_libera  timestamptz;
  v_n       int;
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

  select b.motivo into v_bloqueo from public.bloqueos b where b.fecha = p_fecha;
  if found then return 'Día no disponible: ' || v_bloqueo; end if;

  if not (p_hora = any (v_cfg.horas_bloques)) then return 'Horario no válido.'; end if;

  if exists (select 1 from public.citas c
             where c.fecha = p_fecha and c.hora = p_hora and c.estado <> 'cancelada'
               and c.id is distinct from p_ignorar_cita) then
    return 'Ese horario ya está ocupado.';
  end if;

  if v_dow <= 3 then
    -- Lunes a miércoles: solo proveedores básicos
    if v_prov.tipo <> 'basico' then
      return 'Lunes a miércoles se reciben proveedores básicos. Tu día es jueves o viernes.';
    end if;
    select count(*) into v_n from public.citas c join public.perfiles p on p.id = c.proveedor_id
      where c.fecha = p_fecha and c.estado <> 'cancelada' and p.tipo = 'basico'
        and c.id is distinct from p_ignorar_cita;
    if v_n >= v_cfg.max_basicos_lun_mie then return 'El cupo de ese día está lleno.'; end if;
  else
    -- Jueves y viernes: prioridad a proveedores de volumen
    if v_prov.tipo = 'volumen' then
      select count(*) into v_n from public.citas c join public.perfiles p on p.id = c.proveedor_id
        where c.fecha = p_fecha and c.estado <> 'cancelada' and p.tipo = 'volumen'
          and c.id is distinct from p_ignorar_cita;
      if v_n >= v_cfg.max_volumen_jue_vie then return 'El cupo de volumen de ese día está lleno.'; end if;
      if exists (select 1 from public.citas c join public.perfiles p on p.id = c.proveedor_id
                 where c.fecha = p_fecha and c.estado <> 'cancelada' and p.tipo = 'basico'
                   and c.id is distinct from p_ignorar_cita) then
        return 'Ese día ya se abrió a proveedores básicos.';
      end if;
    else
      v_libera := ((p_fecha - 1)::timestamp + make_interval(hours => v_cfg.hora_liberacion_basicos))
                  at time zone 'America/Mexico_City';
      if p_ahora < v_libera then
        return format('Jueves y viernes son prioridad para proveedores de volumen. Si quedan lugares, se abren a básicos el %s a las %s:00.',
                      to_char(p_fecha - 1, 'DD/MM/YYYY'), v_cfg.hora_liberacion_basicos);
      end if;
    end if;
  end if;

  -- Límites por proveedor
  if exists (select 1 from public.citas c
             where c.proveedor_id = p_proveedor and c.fecha = p_fecha and c.estado <> 'cancelada'
               and c.id is distinct from p_ignorar_cita) then
    return 'Ya tienes una cita ese día.';
  end if;
  select count(*) into v_n from public.citas c
    where c.proveedor_id = p_proveedor and c.estado = 'confirmada' and c.fecha >= v_hoy
      and c.id is distinct from p_ignorar_cita;
  if v_n >= v_cfg.max_citas_activas then
    return format('Ya tienes %s citas activas (el máximo). Espera a que se realice alguna.', v_cfg.max_citas_activas);
  end if;

  return null;
end $$;

-- Validación más ligera para movimientos hechos por el administrador
create or replace function public.citas_validar_admin(
  p_fecha date, p_hora smallint, p_ignorar_cita uuid default null, p_ahora timestamptz default now()
) returns text
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  v_cfg     public.citas_config;
  v_hoy     date := (p_ahora at time zone 'America/Mexico_City')::date;
  v_bloqueo text;
begin
  select * into v_cfg from public.citas_config;
  if p_fecha is null or p_hora is null then return 'Falta la fecha o el horario.'; end if;
  if p_fecha < v_hoy then return 'No se puede agendar en una fecha pasada.'; end if;
  if extract(isodow from p_fecha) > 5 then return 'El CEDIS no recibe en fin de semana.'; end if;
  select b.motivo into v_bloqueo from public.bloqueos b where b.fecha = p_fecha;
  if found then return 'Día bloqueado: ' || v_bloqueo; end if;
  if not (p_hora = any (v_cfg.horas_bloques)) then return 'Horario no válido.'; end if;
  if exists (select 1 from public.citas c
             where c.fecha = p_fecha and c.hora = p_hora and c.estado <> 'cancelada'
               and c.id is distinct from p_ignorar_cita) then
    return 'Ese horario ya está ocupado.';
  end if;
  return null;
end $$;

-- =====================================================================
-- Funciones que usan las pantallas
-- =====================================================================

-- Disponibilidad del calendario (el proveedor no ve nombres de otros proveedores)
create or replace function public.disponibilidad(p_desde date, p_hasta date)
returns table (fecha date, hora smallint, estado text, motivo text, cita_id uuid,
               es_mia boolean, proveedor text, proveedor_tipo text)
language plpgsql stable security definer set search_path = public, pg_temp as $$
#variable_conflict use_column
declare
  v_rol  public.rol_usuario := public.mi_rol();
  v_cfg  public.citas_config;
  d      date;
  h      smallint;
  v_c    public.citas;
  v_blq  text;
  v_mot  text;
  v_nom  text;
  v_tip  text;
begin
  if v_rol is null then raise exception 'No autorizado' using errcode = '42501'; end if;
  if p_desde is null or p_hasta is null or p_hasta < p_desde or p_hasta - p_desde > 62 then
    raise exception 'Rango de fechas no válido' using errcode = 'P0001';
  end if;
  select * into v_cfg from public.citas_config;

  for d in select g::date from generate_series(p_desde, p_hasta, interval '1 day') g loop
    continue when extract(isodow from d) > 5;
    select b.motivo into v_blq from public.bloqueos b where b.fecha = d;
    foreach h in array v_cfg.horas_bloques loop
      if v_blq is not null then
        return query select d, h, 'bloqueado'::text, v_blq, null::uuid, false, null::text, null::text;
        continue;
      end if;
      select * into v_c from public.citas c where c.fecha = d and c.hora = h and c.estado <> 'cancelada';
      if found then
        if v_rol = 'proveedor' then
          if v_c.proveedor_id = auth.uid() then
            return query select d, h, 'ocupado'::text, null::text, v_c.id, true, null::text, null::text;
          else
            return query select d, h, 'ocupado'::text, null::text, null::uuid, false, null::text, null::text;
          end if;
        else
          select p.nombre, p.tipo::text into v_nom, v_tip from public.perfiles p where p.id = v_c.proveedor_id;
          return query select d, h, 'ocupado'::text, null::text, v_c.id, false, v_nom, v_tip;
        end if;
      else
        if v_rol = 'proveedor' then
          v_mot := public.citas_evaluar(auth.uid(), d, h);
          return query select d, h, case when v_mot is null then 'libre' else 'no_disponible' end::text,
                              v_mot, null::uuid, false, null::text, null::text;
        else
          return query select d, h, 'libre'::text, null::text, null::uuid, false, null::text, null::text;
        end if;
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
begin
  perform public.exigir_rol('proveedor');
  if p_fecha is null or p_hora is null then
    raise exception 'Elige una fecha y un horario.' using errcode = 'P0001';
  end if;
  -- Candado 1 (por proveedor): evita que un mismo proveedor, con varias solicitudes
  -- simultáneas, se pase del límite de citas activas.
  perform pg_advisory_xact_lock(hashtext('citas_proveedor'), hashtext(auth.uid()::text));
  -- Candado 2 (por día): dos proveedores no pueden validar cupos del mismo día a la vez.
  -- Siempre se toman en este orden (proveedor → día) para evitar bloqueos mutuos.
  perform pg_advisory_xact_lock(hashtext('citas'), (p_fecha - date '2000-01-01'));
  v_motivo := public.citas_evaluar(auth.uid(), p_fecha, p_hora);
  if v_motivo is not null then
    raise exception '%', v_motivo using errcode = 'P0001';
  end if;
  begin
    insert into public.citas (proveedor_id, fecha, hora, pedido, cajas, tarimas, tipo_unidad, placas,
                              chofer, telefono_chofer, notas, creado_por)
    values (auth.uid(), p_fecha, p_hora, nullif(btrim(p_pedido), ''), p_cajas, p_tarimas,
            nullif(btrim(p_tipo_unidad), ''), nullif(btrim(p_placas), ''), nullif(btrim(p_chofer), ''),
            nullif(btrim(p_telefono_chofer), ''), nullif(btrim(p_notas), ''), auth.uid())
    returning * into v_cita;
  exception when unique_violation then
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
begin
  perform public.exigir_rol('admin_principal', 'admin');
  if not exists (select 1 from public.perfiles where id = p_proveedor and rol = 'proveedor' and activo) then
    raise exception 'Proveedor no válido.' using errcode = 'P0001';
  end if;
  perform pg_advisory_xact_lock(hashtext('citas'), (p_fecha - date '2000-01-01'));
  v_motivo := public.citas_validar_admin(p_fecha, p_hora);
  if v_motivo is not null then raise exception '%', v_motivo using errcode = 'P0001'; end if;
  begin
    insert into public.citas (proveedor_id, fecha, hora, pedido, cajas, tarimas, tipo_unidad, placas,
                              chofer, telefono_chofer, notas, creado_por)
    values (p_proveedor, p_fecha, p_hora, nullif(btrim(p_pedido), ''), p_cajas, p_tarimas,
            nullif(btrim(p_tipo_unidad), ''), nullif(btrim(p_placas), ''), nullif(btrim(p_chofer), ''),
            nullif(btrim(p_telefono_chofer), ''), nullif(btrim(p_notas), ''), auth.uid())
    returning * into v_cita;
  exception when unique_violation then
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
  v_motivo := public.citas_validar_admin(p_fecha, p_hora, p_cita);
  if v_motivo is not null then raise exception '%', v_motivo using errcode = 'P0001'; end if;
  begin
    update public.citas set fecha = p_fecha, hora = p_hora where id = p_cita returning * into v_c;
  exception when unique_violation then
    raise exception 'No se pudo mover: el proveedor ya tiene otra cita ese día.' using errcode = 'P0001';
  end;
  update public.citas_solicitudes
     set estado = 'atendida', resuelta_en = now(), resuelta_por = auth.uid(), respuesta = coalesce(respuesta, 'Cita reprogramada')
   where cita_id = p_cita and estado = 'pendiente';
  return v_c;
end $$;

create or replace function public.admin_cancelar_cita(p_cita uuid, p_motivo text default null)
returns public.citas
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_c public.citas;
begin
  perform public.exigir_rol('admin_principal', 'admin');
  update public.citas set estado = 'cancelada', motivo_cancelacion = nullif(btrim(p_motivo), '')
   where id = p_cita and estado = 'confirmada' returning * into v_c;
  if not found then raise exception 'Solo se pueden cancelar citas confirmadas.' using errcode = 'P0001'; end if;
  update public.citas_solicitudes
     set estado = 'atendida', resuelta_en = now(), resuelta_por = auth.uid(), respuesta = coalesce(respuesta, 'Cita cancelada')
   where cita_id = p_cita and estado = 'pendiente';
  return v_c;
end $$;

-- p_valor = true marca "no entregó"; p_valor = false lo revierte (por si fue error)
create or replace function public.admin_marcar_no_entrego(p_cita uuid, p_valor boolean default true)
returns public.citas
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_c   public.citas;
  v_hoy date := (now() at time zone 'America/Mexico_City')::date;
begin
  perform public.exigir_rol('admin_principal', 'admin');
  select * into v_c from public.citas where id = p_cita for update;
  if not found then raise exception 'La cita no existe.' using errcode = 'P0001'; end if;
  if p_valor then
    if v_c.estado <> 'confirmada' then raise exception 'Solo se puede marcar una cita confirmada.' using errcode = 'P0001'; end if;
    if v_c.fecha > v_hoy then raise exception 'No se puede marcar "no entregó" en una cita futura.' using errcode = 'P0001'; end if;
    update public.citas set estado = 'no_entrego' where id = p_cita returning * into v_c;
  else
    if v_c.estado <> 'no_entrego' then raise exception 'La cita no estaba marcada como no entregó.' using errcode = 'P0001'; end if;
    update public.citas set estado = 'confirmada' where id = p_cita returning * into v_c;
  end if;
  return v_c;
end $$;

create or replace function public.solicitar_reprogramacion(p_cita uuid, p_motivo text, p_fecha_preferida date default null)
returns public.citas_solicitudes
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_c   public.citas;
  v_s   public.citas_solicitudes;
  v_hoy date := (now() at time zone 'America/Mexico_City')::date;
begin
  perform public.exigir_rol('proveedor');
  select * into v_c from public.citas where id = p_cita and proveedor_id = auth.uid();
  if not found then raise exception 'Cita no encontrada.' using errcode = 'P0001'; end if;
  if v_c.estado <> 'confirmada' or v_c.fecha < v_hoy then
    raise exception 'Solo puedes solicitar cambio de una cita confirmada y vigente.' using errcode = 'P0001';
  end if;
  begin
    insert into public.citas_solicitudes (cita_id, proveedor_id, motivo, fecha_preferida)
    values (p_cita, auth.uid(), btrim(p_motivo), p_fecha_preferida) returning * into v_s;
  exception
    when unique_violation then
      raise exception 'Esa cita ya tiene una solicitud pendiente.' using errcode = 'P0001';
    when check_violation then
      raise exception 'Escribe el motivo (mínimo 3 caracteres).' using errcode = 'P0001';
  end;
  return v_s;
end $$;

create or replace function public.resolver_solicitud(p_id uuid, p_estado text, p_respuesta text default null)
returns public.citas_solicitudes
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_s public.citas_solicitudes;
begin
  perform public.exigir_rol('admin_principal', 'admin');
  if p_estado not in ('atendida', 'rechazada') then
    raise exception 'Estado no válido.' using errcode = 'P0001';
  end if;
  update public.citas_solicitudes
     set estado = p_estado::public.estado_solicitud, respuesta = nullif(btrim(p_respuesta), ''),
         resuelta_en = now(), resuelta_por = auth.uid()
   where id = p_id and estado = 'pendiente' returning * into v_s;
  if not found then raise exception 'La solicitud ya fue resuelta o no existe.' using errcode = 'P0001'; end if;
  return v_s;
end $$;

create or replace function public.admin_bloquear_dia(p_fecha date, p_motivo text)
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
  select count(*) into v_n from public.citas where fecha = p_fecha and estado = 'confirmada';
  if v_n > 0 then
    raise exception 'Ese día tiene % cita(s) confirmada(s). Muévelas o cancélalas antes de bloquearlo.', v_n using errcode = 'P0001';
  end if;
  begin
    insert into public.bloqueos (fecha, motivo, creado_por) values (p_fecha, btrim(p_motivo), auth.uid()) returning * into v_b;
  exception
    when unique_violation then raise exception 'Ese día ya está bloqueado.' using errcode = 'P0001';
    when check_violation then raise exception 'Escribe el motivo (mínimo 3 caracteres).' using errcode = 'P0001';
  end;
  return v_b;
end $$;

create or replace function public.admin_desbloquear_dia(p_fecha date)
returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform public.exigir_rol('admin_principal', 'admin');
  delete from public.bloqueos where fecha = p_fecha;
end $$;

-- Gestión de perfiles (las contraseñas se manejan en la Edge Function admin-usuarios)
create or replace function public.admin_registrar_perfil(
  p_id uuid, p_rol public.rol_usuario, p_nombre text,
  p_tipo public.tipo_proveedor default null, p_correo text default null, p_telefono text default null,
  p_usuario text default null, p_num_prov text default null, p_comprador text default null, p_tipo_entrega text default null
) returns public.perfiles
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_quien public.rol_usuario := public.exigir_rol('admin_principal', 'admin');
  v_p     public.perfiles;
  v_c     text;
  v_usu   text := lower(nullif(btrim(p_usuario), ''));
begin
  if p_rol = 'admin_principal' then
    raise exception 'El administrador principal no se puede crear desde el sistema.' using errcode = 'P0001';
  end if;
  if p_rol <> 'proveedor' and v_quien <> 'admin_principal' then
    raise exception 'Solo el administrador principal crea al personal (administradores y personal ISSSTE).' using errcode = 'P0001';
  end if;
  if p_rol = 'proveedor' and p_tipo is null then
    raise exception 'Indica si el proveedor es básico o de volumen.' using errcode = 'P0001';
  end if;
  if p_rol <> 'proveedor' and v_usu is null then
    raise exception 'Indica el nombre de usuario con el que iniciará sesión.' using errcode = 'P0001';
  end if;
  if v_usu is not null and v_usu !~ '^[a-z0-9][a-z0-9._-]{2,39}$' then
    raise exception 'El nombre de usuario debe tener de 3 a 40 caracteres: letras sin acento, números, punto, guion o guion bajo (sin espacios).' using errcode = 'P0001';
  end if;
  -- el usuario de alguien no puede ser el correo de otra persona (con cualquiera de los dos se inicia sesión)
  if v_usu is not null and exists (select 1 from public.perfiles where lower(correo_contacto) = v_usu and rol <> 'proveedor') then
    raise exception 'Ya existe ese nombre de usuario.' using errcode = 'P0001';
  end if;
  if not exists (select 1 from auth.users where id = p_id) then
    raise exception 'La cuenta de acceso no existe.' using errcode = 'P0001';
  end if;
  begin
    insert into public.perfiles (id, rol, nombre, tipo, correo_contacto, telefono, usuario, num_prov, comprador, tipo_entrega)
    values (p_id, p_rol, btrim(p_nombre), case when p_rol = 'proveedor' then p_tipo end,
            lower(nullif(btrim(p_correo), '')), nullif(btrim(p_telefono), ''),
            case when p_rol <> 'proveedor' then v_usu end,
            case when p_rol = 'proveedor' then nullif(btrim(p_num_prov), '') end,
            case when p_rol = 'proveedor' then nullif(btrim(p_comprador), '') end,
            case when p_rol = 'proveedor' then nullif(btrim(p_tipo_entrega), '') end)
    returning * into v_p;
  exception
    when unique_violation then
      get stacked diagnostics v_c = constraint_name;
      raise exception '%', case v_c when 'perfiles_usuario_unico' then 'Ya existe ese nombre de usuario.'
        when 'perfiles_num_prov_unico' then 'Ya existe un proveedor con ese número.'
        when 'perfiles_correo_personal_unico' then 'Ya existe un usuario con ese correo.'
        else 'Ya existe un usuario con ese nombre.' end using errcode = 'P0001';
    when check_violation then
      raise exception '%', case when v_c is null then 'Revisa los datos (nombre, correo, usuario, número, comprador o teléfono no válidos).' end using errcode = 'P0001';
  end;
  return v_p;
end $$;

create or replace function public.admin_actualizar_perfil(
  p_id uuid, p_nombre text default null, p_tipo public.tipo_proveedor default null,
  p_correo text default null, p_telefono text default null, p_activo boolean default null,
  p_forzar_cambio_password boolean default null,
  p_usuario text default null, p_num_prov text default null, p_comprador text default null, p_tipo_entrega text default null
) returns public.perfiles
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_quien public.rol_usuario := public.exigir_rol('admin_principal', 'admin');
  v_p     public.perfiles;
  v_c     text;
  v_usu   text := lower(nullif(btrim(p_usuario), ''));
begin
  select * into v_p from public.perfiles where id = p_id for update;
  if not found then raise exception 'Usuario no encontrado.' using errcode = 'P0001'; end if;
  if v_p.rol <> 'proveedor' and v_quien <> 'admin_principal' then
    raise exception 'Solo el administrador principal modifica al personal.' using errcode = 'P0001';
  end if;
  if v_p.id = auth.uid() and p_activo is not null and p_activo = false then
    raise exception 'No puedes desactivar tu propio usuario.' using errcode = 'P0001';
  end if;
  if v_p.rol = 'admin_principal' and v_p.id <> auth.uid() then
    raise exception 'No se puede modificar al administrador principal.' using errcode = 'P0001';
  end if;
  if v_p.rol <> 'proveedor' and p_usuario is not null then
    if v_usu is null then raise exception 'El usuario no puede quedar vacío.' using errcode = 'P0001'; end if;
    if v_usu !~ '^[a-z0-9][a-z0-9._-]{2,39}$' then
      raise exception 'El nombre de usuario debe tener de 3 a 40 caracteres: letras sin acento, números, punto, guion o guion bajo (sin espacios).' using errcode = 'P0001';
    end if;
    if exists (select 1 from public.perfiles where lower(correo_contacto) = v_usu and rol <> 'proveedor' and id <> p_id) then
      raise exception 'Ya existe ese nombre de usuario.' using errcode = 'P0001';
    end if;
  end if;
  begin
    update public.perfiles set
      nombre = coalesce(nullif(btrim(p_nombre), ''), nombre),
      tipo = case when rol = 'proveedor' then coalesce(p_tipo, tipo) else null end,
      correo_contacto = case when p_correo is null then correo_contacto else lower(nullif(btrim(p_correo), '')) end,
      telefono = case when p_telefono is null then telefono else nullif(btrim(p_telefono), '') end,
      usuario = case when rol = 'proveedor' or p_usuario is null then usuario else v_usu end,
      num_prov = case when rol <> 'proveedor' or p_num_prov is null then num_prov else nullif(btrim(p_num_prov), '') end,
      comprador = case when rol <> 'proveedor' or p_comprador is null then comprador else nullif(btrim(p_comprador), '') end,
      tipo_entrega = case when rol <> 'proveedor' or p_tipo_entrega is null then tipo_entrega else nullif(btrim(p_tipo_entrega), '') end,
      activo = coalesce(p_activo, activo),
      debe_cambiar_password = coalesce(p_forzar_cambio_password, debe_cambiar_password)
    where id = p_id returning * into v_p;
  exception
    when unique_violation then
      get stacked diagnostics v_c = constraint_name;
      raise exception '%', case v_c when 'perfiles_usuario_unico' then 'Ya existe ese nombre de usuario.'
        when 'perfiles_num_prov_unico' then 'Ya existe un proveedor con ese número.'
        when 'perfiles_correo_personal_unico' then 'Ya existe un usuario con ese correo.'
        else 'Ya existe un usuario con ese nombre.' end using errcode = 'P0001';
    when check_violation then raise exception 'Revisa los datos (nombre, correo, usuario, número, comprador o teléfono no válidos).' using errcode = 'P0001';
  end;
  return v_p;
end $$;

-- Reinicio de contraseña: la Edge Function llama a esto ANTES de cambiar la contraseña. Valida permisos, marca que debe
-- cambiarla y deja el único registro de perfiles que la bitácora muestra ("Contraseña reiniciada").
create or replace function public.admin_reiniciar_password(p_id uuid)
returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_quien public.rol_usuario := public.exigir_rol('admin_principal', 'admin');
  v_p     public.perfiles;
  v_nom   text;
begin
  select * into v_p from public.perfiles where id = p_id for update;
  if not found then raise exception 'Usuario no encontrado.' using errcode = 'P0001'; end if;
  if v_p.rol <> 'proveedor' and v_quien <> 'admin_principal' then
    raise exception 'Solo el administrador principal modifica al personal.' using errcode = 'P0001';
  end if;
  if v_p.rol = 'admin_principal' and v_p.id <> auth.uid() then
    raise exception 'No se puede modificar al administrador principal.' using errcode = 'P0001';
  end if;
  update public.perfiles set debe_cambiar_password = true where id = p_id;
  select nombre into v_nom from public.perfiles where id = auth.uid();
  insert into public.auditoria (actor_id, actor_nombre, actor_rol, accion, tabla, registro_id, resumen)
  values (auth.uid(), v_nom, v_quien::text, 'password_reiniciada', 'perfiles', p_id::text, 'Contraseña reiniciada: ' || v_p.nombre);
end $$;

-- El usuario confirma que ya cambió su contraseña temporal.
create or replace function public.marcar_password_cambiado()
returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if auth.uid() is null then raise exception 'No autorizado' using errcode = '42501'; end if;
  update public.perfiles set debe_cambiar_password = false where id = auth.uid() and activo;
end $$;

-- Reporte por proveedor (directivos y administradores)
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
           coalesce(sum(c.cajas) filter (where c.estado <> 'cancelada'), 0)::bigint,
           coalesce(sum(c.tarimas) filter (where c.estado <> 'cancelada'), 0)::bigint
      from public.citas c join public.perfiles p on p.id = c.proveedor_id
     where c.fecha between p_desde and p_hasta
     group by p.id, p.nombre, p.num_prov, p.comprador, p.tipo_entrega, p.tipo
     order by p.nombre;
end $$;

create or replace function public.actualizar_config(
  p_horas smallint[], p_max_basicos smallint, p_max_volumen smallint, p_dias_min smallint,
  p_dias_max smallint, p_hora_liberacion smallint, p_max_activas smallint
) returns public.citas_config
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_c public.citas_config;
begin
  perform public.exigir_rol('admin_principal');
  if p_horas is null or cardinality(p_horas) = 0 or cardinality(p_horas) > 12
     or exists (select 1 from unnest(p_horas) h where h is null or h not between 0 and 23)
     or (select count(distinct h) from unnest(p_horas) h) <> cardinality(p_horas) then
    raise exception 'Los horarios no son válidos (horas distintas entre 0 y 23).' using errcode = 'P0001';
  end if;
  begin
    update public.citas_config set
      horas_bloques = (select array_agg(h order by h) from unnest(p_horas) h),
      max_basicos_lun_mie = p_max_basicos, max_volumen_jue_vie = p_max_volumen,
      dias_min_anticipacion = p_dias_min, dias_max_anticipacion = p_dias_max,
      hora_liberacion_basicos = p_hora_liberacion, max_citas_activas = p_max_activas
    returning * into v_c;
  exception when check_violation then
    raise exception 'Algún valor de la configuración está fuera de rango.' using errcode = 'P0001';
  end;
  return v_c;
end $$;

-- =====================================================================
-- Control de intentos de inicio de sesión (solo lo usa la Edge Function "login")
-- Cada intento se CUENTA ANTES de verificar la contraseña, de forma atómica:
-- aunque alguien mande 100 intentos al mismo tiempo, solo pasan p_max.
-- =====================================================================
create or replace function public.login_intentar(p_clave text, p_max integer, p_ventana_seg integer, p_bloqueo_seg integer)
returns table (permitido boolean, espera_seg integer)
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v public.login_intentos;
  n integer;
begin
  insert into public.login_intentos (clave, fallidos, ultimo_intento) values (p_clave, 0, now())
  on conflict (clave) do nothing;
  select * into v from public.login_intentos where clave = p_clave for update;

  if v.bloqueado_hasta is not null and v.bloqueado_hasta > now() then
    return query select false, ceil(extract(epoch from (v.bloqueado_hasta - now())))::integer;
    return;
  end if;

  -- bloqueo vencido o ventana vieja: se reinicia la cuenta
  if v.bloqueado_hasta is not null or v.ultimo_intento < now() - make_interval(secs => p_ventana_seg) then
    n := 1;
  else
    n := v.fallidos + 1;
  end if;

  update public.login_intentos
     set fallidos = n, ultimo_intento = now(),
         bloqueado_hasta = case when n >= p_max then now() + make_interval(secs => p_bloqueo_seg) else null end
   where clave = p_clave;

  -- limpieza ocasional de registros viejos
  if random() < 0.02 then
    delete from public.login_intentos
     where ultimo_intento < now() - interval '1 day' and (bloqueado_hasta is null or bloqueado_hasta < now());
  end if;

  return query select true, 0;
end $$;

create or replace function public.login_exito(p_clave text)
returns void
language sql security definer set search_path = public, pg_temp as $$
  delete from public.login_intentos where clave = p_clave
$$;

-- =====================================================================
-- Seguridad: RLS y permisos
-- =====================================================================
alter table public.perfiles          enable row level security;
alter table public.citas_config      enable row level security;
alter table public.bloqueos          enable row level security;
alter table public.citas             enable row level security;
alter table public.citas_solicitudes enable row level security;
alter table public.auditoria         enable row level security;
alter table public.login_intentos    enable row level security;

create policy perfiles_ver on public.perfiles for select to authenticated
  using (id = auth.uid() or public.mi_rol() in ('admin_principal', 'admin', 'directivo'));
create policy config_ver on public.citas_config for select to authenticated
  using (public.mi_rol() is not null);
create policy bloqueos_ver on public.bloqueos for select to authenticated
  using (public.mi_rol() is not null);
create policy citas_ver on public.citas for select to authenticated
  using (public.mi_rol() in ('admin_principal', 'admin', 'directivo')
         or (public.mi_rol() = 'proveedor' and proveedor_id = auth.uid()));
create policy solicitudes_ver on public.citas_solicitudes for select to authenticated
  using (public.mi_rol() in ('admin_principal', 'admin', 'directivo')
         or (public.mi_rol() = 'proveedor' and proveedor_id = auth.uid()));
create policy auditoria_ver on public.auditoria for select to authenticated
  using (public.mi_rol() in ('admin_principal', 'admin', 'directivo'));
-- login_intentos: sin políticas = nadie (excepto service_role) puede leerla.

-- Quitar TODO permiso por defecto y dar solo lectura (filtrada por RLS)
revoke all on all tables    in schema public from anon, authenticated;
revoke all on all sequences in schema public from anon, authenticated;
revoke all on all functions in schema public from public, anon, authenticated;
grant usage on schema public to anon, authenticated;
grant select on public.perfiles, public.citas_config, public.bloqueos, public.citas,
                public.citas_solicitudes, public.auditoria to authenticated;

-- Solo estas funciones se pueden llamar desde la pantalla (y solo con sesión iniciada)
-- (mi_rol() debe poder ejecutarse porque las políticas de seguridad la usan; solo
--  devuelve el rol del propio usuario)
grant execute on function
  public.mi_rol(),
  public.disponibilidad(date, date),
  public.agendar_cita(date, smallint, text, integer, integer, text, text, text, text, text),
  public.admin_crear_cita(uuid, date, smallint, text, integer, integer, text, text, text, text, text),
  public.admin_mover_cita(uuid, date, smallint),
  public.admin_cancelar_cita(uuid, text),
  public.admin_marcar_no_entrego(uuid, boolean),
  public.solicitar_reprogramacion(uuid, text, date),
  public.resolver_solicitud(uuid, text, text),
  public.admin_bloquear_dia(date, text),
  public.admin_desbloquear_dia(date),
  public.admin_registrar_perfil(uuid, public.rol_usuario, text, public.tipo_proveedor, text, text, text, text, text, text),
  public.admin_actualizar_perfil(uuid, text, public.tipo_proveedor, text, text, boolean, boolean, text, text, text, text),
  public.admin_reiniciar_password(uuid),
  public.marcar_password_cambiado(),
  public.reporte_proveedores(date, date),
  public.actualizar_config(smallint[], smallint, smallint, smallint, smallint, smallint, smallint)
to authenticated;

-- Control de intentos de login: SOLO la Edge Function (service_role) puede usarlo
grant execute on function public.login_intentar(text, integer, integer, integer) to service_role;
grant execute on function public.login_exito(text) to service_role;
grant select, insert on public.perfiles to service_role;
grant select, insert, update, delete on public.login_intentos to service_role;

-- Que las funciones y tablas futuras tampoco queden abiertas por defecto
alter default privileges in schema public revoke all on tables    from anon, authenticated;
alter default privileges in schema public revoke all on functions from public, anon, authenticated;

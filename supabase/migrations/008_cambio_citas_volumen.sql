-- =====================================================================
-- 008: reglas para cambiar/reprogramar citas (sobre todo de volumen)
--   1) Se puede agendar desde el día en curso (dias_min_anticipacion = 0),
--      pero no en un horario que ya empezó.
--   2) Una cita de volumen solo se mueve/crea en jueves o viernes (admin también).
--   3) opciones_cambio(): lista las fechas/horarios a los que SÍ se puede mover
--      una cita, con las mismas reglas que usa el proveedor al agendar, sin contar
--      la propia cita contra sus límites. Al administrador le marca los espacios
--      que dejó libres una cancelación reciente.
-- =====================================================================

-- ---------- 1) Agendar desde hoy; no en horarios que ya empezaron ----------
update public.citas_config set dias_min_anticipacion = 0;

do $$
declare v_def text;
begin
  v_def := pg_get_functiondef('public.citas_evaluar(uuid, date, smallint, timestamptz, uuid)'::regprocedure);
  v_def := replace(v_def,
    $a$  if v_dow > 5 then return 'El CEDIS no recibe en fin de semana.'; end if;$a$,
    $b$  if v_dow > 5 then return 'El CEDIS no recibe en fin de semana.'; end if;
  if p_fecha = v_hoy and p_hora <= extract(hour from (p_ahora at time zone 'America/Mexico_City'))::int then
    return 'Ese horario ya pasó.';
  end if;$b$);
  v_def := replace(v_def,
    $a$  if p_fecha < v_hoy + v_cfg.dias_min_anticipacion then$a$,
    $b$  if p_fecha < v_hoy then return 'No se puede agendar en una fecha pasada.'; end if;
  if p_fecha < v_hoy + v_cfg.dias_min_anticipacion then$b$);
  if position('Ese horario ya pasó' in v_def) = 0 or position('fecha pasada' in v_def) = 0 then raise exception 'No se pudo actualizar citas_evaluar'; end if;
  execute v_def;
end $$;

-- ---------- 2) Volumen: solo jueves y viernes (también cuando mueve o crea el administrador) ----------
do $$
declare v_def text;
begin
  v_def := pg_get_functiondef('public.admin_mover_cita(uuid, date, smallint)'::regprocedure);
  v_def := replace(v_def,
    $a$  perform pg_advisory_xact_lock(hashtext('citas'), (p_fecha - date '2000-01-01'));$a$,
    $b$  if extract(isodow from p_fecha) <= 3
     and exists (select 1 from public.perfiles p where p.id = v_c.proveedor_id and p.tipo = 'volumen') then
    raise exception 'Los proveedores de volumen solo se reciben jueves y viernes.' using errcode = 'P0001';
  end if;
  perform pg_advisory_xact_lock(hashtext('citas'), (p_fecha - date '2000-01-01'));$b$);
  if position('solo se reciben jueves y viernes' in v_def) = 0 then raise exception 'No se pudo actualizar admin_mover_cita'; end if;
  execute v_def;

  v_def := pg_get_functiondef('public.admin_crear_cita(uuid, date, smallint, text, integer, integer, text, text, text, text, text)'::regprocedure);
  v_def := replace(v_def,
    $a$  v_bl := case when v_tipo = 'volumen' then 2 else 1 end;$a$,
    $b$  v_bl := case when v_tipo = 'volumen' then 2 else 1 end;
  if v_tipo = 'volumen' and extract(isodow from p_fecha) <= 3 then
    raise exception 'Los proveedores de volumen solo se reciben jueves y viernes.' using errcode = 'P0001';
  end if;$b$);
  if position('solo se reciben jueves y viernes' in v_def) = 0 then raise exception 'No se pudo actualizar admin_crear_cita'; end if;
  execute v_def;
end $$;

-- ---------- 3) Opciones para cambiar una cita ----------
create or replace function public.opciones_cambio(p_cita uuid)
returns table (fecha date, hora smallint, bloques smallint, origen text, detalle text)
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  v_rol  public.rol_usuario := public.mi_rol();
  v_c    public.citas;
  v_cfg  public.citas_config;
  v_tipo public.tipo_proveedor;
  v_hoy  date := (now() at time zone 'America/Mexico_City')::date;
  d      date;
  h      smallint;
  v_msg  text;
  v_canc text;
begin
  if v_rol is null or v_rol not in ('proveedor', 'admin', 'admin_principal') then
    raise exception 'No autorizado' using errcode = '42501';
  end if;
  select * into v_c from public.citas where id = p_cita;
  if not found or (v_rol = 'proveedor' and v_c.proveedor_id <> auth.uid()) then
    raise exception 'Cita no encontrada.' using errcode = 'P0001';
  end if;
  select * into v_cfg from public.citas_config;
  select p.tipo into v_tipo from public.perfiles p where p.id = v_c.proveedor_id;

  for d in select g::date from generate_series(v_hoy + v_cfg.dias_min_anticipacion, v_hoy + v_cfg.dias_max_anticipacion, interval '1 day') g loop
    continue when extract(isodow from d) > 5;
    -- Al administrador no se le sugiere meter a un básico en los días de volumen
    continue when v_rol <> 'proveedor' and v_tipo = 'basico' and extract(isodow from d) >= 4;
    foreach h in array v_cfg.horas_bloques loop
      continue when d = v_c.fecha and h = v_c.hora;
      continue when v_c.bloques >= 2 and not (h = any (v_cfg.turnos_volumen));
      -- mismas reglas que al agendar, sin contar esta misma cita
      v_msg := public.citas_evaluar(v_c.proveedor_id, d, h, now(), p_cita);
      continue when v_msg is not null;
      v_canc := null;
      if v_rol <> 'proveedor' then
        select p.nombre into v_canc
          from public.citas x join public.perfiles p on p.id = x.proveedor_id
         where x.fecha = d and x.estado = 'cancelada' and x.actualizado_en > now() - interval '21 days'
           and int4range(x.ocupa_desde::int, x.ocupa_hasta::int) && int4range(h::int, (h + 2 * v_c.bloques)::int)
         order by x.actualizado_en desc limit 1;
      end if;
      return query select d, h, v_c.bloques, case when v_canc is not null then 'cancelada' else 'libre' end, v_canc;
    end loop;
  end loop;
end $$;
revoke all on function public.opciones_cambio(uuid) from public, anon;
grant execute on function public.opciones_cambio(uuid) to authenticated;

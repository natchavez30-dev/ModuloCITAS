-- =====================================================================
-- 009: limpiar los datos de prueba (solo administrador principal)
--   Borra citas, solicitudes de cambio, bloqueos de día/horario, cupos especiales
--   y la bitácora. NO toca usuarios, configuración ni feriados.
--   La bitácora es inmutable; esta función es la única forma de vaciarla y deja
--   una sola línea que dice quién hizo la limpieza y cuándo.
-- =====================================================================
create or replace function public.contar_datos_prueba()
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  perform public.exigir_rol('admin_principal');
  return jsonb_build_object(
    'citas', (select count(*) from public.citas),
    'solicitudes', (select count(*) from public.citas_solicitudes),
    'bloqueos', (select count(*) from public.bloqueos) + (select count(*) from public.bloqueos_horas),
    'cupos', (select count(*) from public.cupos_dia),
    'bitacora', (select count(*) from public.auditoria));
end $$;

create or replace function public.limpiar_datos_prueba(p_confirmacion text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_antes jsonb;
  v_quien text;
begin
  perform public.exigir_rol('admin_principal');
  if upper(btrim(coalesce(p_confirmacion, ''))) <> 'LIMPIAR' then
    raise exception 'Escribe LIMPIAR para confirmar.' using errcode = 'P0001';
  end if;
  v_antes := public.contar_datos_prueba();
  select nombre into v_quien from public.perfiles where id = auth.uid();

  delete from public.citas_solicitudes;
  delete from public.citas;
  delete from public.bloqueos_horas;
  delete from public.bloqueos;
  delete from public.cupos_dia;

  alter table public.auditoria disable trigger auditoria_sin_cambios;
  delete from public.auditoria;
  alter table public.auditoria enable trigger auditoria_sin_cambios;

  insert into public.auditoria (actor_id, actor_nombre, actor_rol, accion, tabla, resumen, antes)
  values (auth.uid(), v_quien, 'admin_principal', 'LIMPIEZA', 'sistema',
          'Limpieza de datos de prueba: se borraron citas, solicitudes, bloqueos, cupos especiales y la bitácora anterior.', v_antes);
  return v_antes;
end $$;

revoke all on function public.contar_datos_prueba() from public, anon;
revoke all on function public.limpiar_datos_prueba(text) from public, anon;
grant execute on function public.contar_datos_prueba() to authenticated;
grant execute on function public.limpiar_datos_prueba(text) to authenticated;

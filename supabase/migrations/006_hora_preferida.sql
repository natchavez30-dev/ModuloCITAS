-- 006: el proveedor puede indicar también el HORARIO que prefiere al pedir un cambio de cita,
-- para que el administrador pueda aceptar la reprogramación con un solo clic.
alter table public.citas_solicitudes add column if not exists hora_preferida smallint check (hora_preferida between 0 and 23);

drop function if exists public.solicitar_reprogramacion(uuid, text, date);
create or replace function public.solicitar_reprogramacion(p_cita uuid, p_motivo text, p_fecha_preferida date default null, p_hora_preferida smallint default null)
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
    insert into public.citas_solicitudes (cita_id, proveedor_id, motivo, fecha_preferida, hora_preferida)
    values (p_cita, auth.uid(), btrim(p_motivo), p_fecha_preferida, case when p_fecha_preferida is null then null else p_hora_preferida end) returning * into v_s;
  exception
    when unique_violation then
      raise exception 'Esa cita ya tiene una solicitud pendiente.' using errcode = 'P0001';
    when check_violation then
      raise exception 'Escribe el motivo (mínimo 3 caracteres).' using errcode = 'P0001';
  end;
  return v_s;
end $$;
revoke all on function public.solicitar_reprogramacion(uuid, text, date, smallint) from public, anon;
grant execute on function public.solicitar_reprogramacion(uuid, text, date, smallint) to authenticated;

-- La bitácora también muestra el horario que pidió el proveedor
do $$
declare v_def text;
begin
  v_def := pg_get_functiondef('public.tg_auditar()'::regprocedure);
  v_def := replace(v_def,
    $a$|| coalesce(E'\nFecha que prefiere: ' || public.bit_dia((v_new ->> 'fecha_preferida')::date), '');$a$,
    $b$|| coalesce(E'\nFecha que prefiere: ' || public.bit_dia((v_new ->> 'fecha_preferida')::date)
             || coalesce(' a las ' || (v_new ->> 'hora_preferida') || ':00 hrs', ''), '');$b$);
  if position('hora_preferida' in v_def) = 0 then raise exception 'No se pudo actualizar tg_auditar'; end if;
  execute v_def;
end $$;

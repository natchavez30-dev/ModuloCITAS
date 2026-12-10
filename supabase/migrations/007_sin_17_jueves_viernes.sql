-- 007: jueves y viernes se reciben por turno (mañana y tarde): ya no existe el horario de 17:00 a 19:00 esos días.
-- (No se tocan citas que ya existan a esa hora.)
do $$
declare v_def text;
begin
  -- 1) No se puede agendar ni mover a 17:00 en jueves o viernes
  v_def := pg_get_functiondef('public.conflicto_horario(date, smallint, smallint, boolean, uuid)'::regprocedure);
  v_def := replace(v_def,
    $a$  if not (p_hora = any (v_horas)) then return 'Horario no válido.'; end if;$a$,
    $b$  if not (p_hora = any (v_horas)) then return 'Horario no válido.'; end if;
  if extract(isodow from p_fecha) >= 4 and p_hora >= 17 then
    return 'Jueves y viernes se reciben por turno (mañana o tarde). No hay horario de 17:00 a 19:00.';
  end if;$b$);
  if position('No hay horario de 17:00' in v_def) = 0 then raise exception 'No se pudo actualizar conflicto_horario'; end if;
  execute v_def;

  -- 2) Las pantallas ya no reciben ese horario como libre
  v_def := pg_get_functiondef('public.disponibilidad(date, date)'::regprocedure);
  v_def := replace(v_def,
    $a$      v_hmot := null;
      if v_cerr is null then$a$,
    $b$      continue when h >= 17 and extract(isodow from d) >= 4;
      v_hmot := null;
      if v_cerr is null then$b$);
  if position('continue when h >= 17' in v_def) = 0 then raise exception 'No se pudo actualizar disponibilidad'; end if;
  execute v_def;
end $$;

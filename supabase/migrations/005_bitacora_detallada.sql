-- =====================================================================
-- 005: la bitácora cuenta qué pasó con más detalle (proveedor, tipo, día,
--      horario, motivo, antes/después). Solo cambia el TEXTO de los
--      movimientos nuevos; los anteriores se quedan como estaban.
-- =====================================================================
create or replace function public.bit_dia(p_fecha date) returns text
language sql immutable set search_path = public, pg_temp as $$
  select (array['lunes','martes','miércoles','jueves','viernes','sábado','domingo'])[extract(isodow from p_fecha)::int]
         || ' ' || to_char(p_fecha, 'DD/MM/YYYY')
$$;

create or replace function public.bit_horario(p_hora int, p_bloques int, p_ocupa_dia boolean) returns text
language sql immutable set search_path = public, pg_temp as $$
  select case
    when coalesce(p_ocupa_dia, false) then 'ocupa todo el día'
    when coalesce(p_bloques, 1) >= 2 then 'turno ' || (case when p_hora < 13 then 'mañana' else 'tarde' end)
         || ' ' || p_hora || ':00–' || (p_hora + 2 * p_bloques) || ':00 hrs'
    else p_hora || ':00–' || (p_hora + 2) || ':00 hrs' end
$$;

-- "Proveedor (Tipo) — día, horario" a partir de una cita (en JSON)
create or replace function public.bit_cita(j jsonb) returns text
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce((select p.nombre || ' (' || case p.tipo::text when 'volumen' then 'Volumen' else 'Básico' end || ')'
                     from public.perfiles p where p.id = (j ->> 'proveedor_id')::uuid), 'Proveedor')
         || ' — ' || public.bit_dia((j ->> 'fecha')::date) || ', '
         || public.bit_horario((j ->> 'hora')::int, (j ->> 'bloques')::int, (j ->> 'ocupa_dia')::boolean)
$$;

create or replace function public.bit_tipo_dia(p_fecha date) returns text
language sql immutable set search_path = public, pg_temp as $$
  select case when extract(isodow from p_fecha) >= 4 then 'día de volumen (jueves o viernes)' else 'día de básicos (lunes a miércoles)' end
$$;

revoke all on function public.bit_dia(date), public.bit_horario(int, int, boolean), public.bit_cita(jsonb), public.bit_tipo_dia(date)
  from public, anon, authenticated;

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
  v_cita    jsonb;
  v_det     text;
  k         text;
  v_quien   text;
  v_motivo  text;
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
    v_quien := case when v_actor is null then 'el sistema'
                    when v_actor = (v_ref ->> 'proveedor_id')::uuid then 'el propio proveedor'
                    else 'la administración del CEDIS' end;
    v_motivo := nullif(btrim(coalesce(v_new ->> 'motivo_cancelacion', '')), '');
    if tg_op = 'INSERT' then
      if v_new ->> 'estado' = 'pendiente' then
        v_accion  := 'cita_solicitada';
        v_resumen := 'Solicitud por confirmar: ' || public.bit_cita(v_new)
          || E'\nQué significa: un proveedor básico pidió un día de volumen. El horario queda apartado hasta que un administrador la confirme o la rechace.'
          || coalesce(E'\nPedido: ' || nullif(v_new ->> 'pedido', ''), '');
      else
        v_accion  := 'cita_creada';
        v_resumen := 'Cita creada: ' || public.bit_cita(v_new)
          || E'\nAgendada por: ' || v_quien
          || E'\nTipo de día: ' || public.bit_tipo_dia((v_new ->> 'fecha')::date)
          || coalesce(E'\nPedido: ' || nullif(v_new ->> 'pedido', ''), '');
      end if;
    elsif tg_op = 'UPDATE' then
      if v_old ->> 'estado' <> v_new ->> 'estado' then
        v_accion := case
                      when v_old ->> 'estado' = 'pendiente' and v_new ->> 'estado' = 'confirmada' then 'cita_aprobada'
                      when v_new ->> 'estado' = 'cancelada' and v_new ->> 'rechazada' = 'true' then 'cita_rechazada'
                      when v_new ->> 'estado' = 'cancelada'  then 'cita_cancelada'
                      when v_new ->> 'estado' = 'no_entrego' then 'cita_no_entrego'
                      else 'cita_restaurada' end;
        v_resumen := case v_accion
          when 'cita_aprobada' then 'Solicitud aprobada: ' || public.bit_cita(v_new)
            || E'\nResultado: la solicitud de un proveedor básico en día de volumen quedó confirmada como cita.'
          when 'cita_rechazada' then 'Solicitud rechazada: ' || public.bit_cita(v_new)
            || E'\nResultado: el horario quedó libre; el proveedor puede pedir otro día.'
            || coalesce(E'\nMotivo: ' || v_motivo, E'\nMotivo: no se indicó')
          when 'cita_cancelada' then 'Cita cancelada: ' || public.bit_cita(v_new)
            || E'\nCancelada por: ' || v_quien
            || case when v_old ->> 'estado' = 'pendiente' then E'\nEra una solicitud que aún no estaba confirmada.' else '' end
            || coalesce(E'\nMotivo: ' || v_motivo, '')
          when 'cita_no_entrego' then 'Marcada como NO ENTREGÓ: ' || public.bit_cita(v_new)
            || E'\nResultado: el proveedor no entregó en la fecha acordada.'
          else 'Marca revertida: ' || public.bit_cita(v_new)
            || E'\nEstado anterior: ' || (v_old ->> 'estado') || E'; estado actual: ' || (v_new ->> 'estado') end;
      elsif v_old ->> 'ocupa_dia' <> v_new ->> 'ocupa_dia' then
        v_accion  := 'cita_ocupa_dia';
        v_resumen := case when v_new ->> 'ocupa_dia' = 'true' then 'La cita ocupa todo el día: ' else 'La cita ya no ocupa todo el día: ' end
          || public.bit_cita(v_new)
          || case when v_new ->> 'ocupa_dia' = 'true' then E'\nResultado: ese día ya no se agendan más citas.' else E'\nResultado: el resto del día vuelve a estar disponible.' end;
      elsif v_old ->> 'fecha' <> v_new ->> 'fecha' or v_old ->> 'hora' <> v_new ->> 'hora' then
        v_accion  := 'cita_movida';
        v_resumen := 'Cita movida: ' || coalesce((select p.nombre from public.perfiles p where p.id = (v_new ->> 'proveedor_id')::uuid), 'Proveedor')
          || E'\nAntes: ' || public.bit_dia((v_old ->> 'fecha')::date) || ', ' || public.bit_horario((v_old ->> 'hora')::int, (v_old ->> 'bloques')::int, (v_old ->> 'ocupa_dia')::boolean)
          || E'\nAhora: ' || public.bit_dia((v_new ->> 'fecha')::date) || ', ' || public.bit_horario((v_new ->> 'hora')::int, (v_new ->> 'bloques')::int, (v_new ->> 'ocupa_dia')::boolean);
      else
        v_accion := 'cita_editada';
        v_det := '';
        foreach k in array array['pedido', 'cajas', 'tarimas', 'tipo_unidad', 'placas', 'chofer', 'telefono_chofer', 'notas'] loop
          if v_old ->> k is distinct from v_new ->> k then
            v_det := v_det || E'\n' || case k when 'pedido' then 'Pedido / OC' when 'cajas' then 'Cajas' when 'tarimas' then 'Tarimas'
                       when 'tipo_unidad' then 'Tipo de unidad' when 'placas' then 'Placas' when 'chofer' then 'Chofer'
                       when 'telefono_chofer' then 'Teléfono del chofer' else 'Notas' end
                     || ': ' || coalesce(nullif(v_old ->> k, ''), '(vacío)') || ' → ' || coalesce(nullif(v_new ->> k, ''), '(vacío)');
          end if;
        end loop;
        v_resumen := 'Datos de la cita editados: ' || public.bit_cita(v_new) || v_det;
      end if;
    end if;
  elsif tg_table_name = 'bloqueos' then
    v_resumen := case tg_op
                   when 'DELETE' then 'Día desbloqueado: ' || public.bit_dia((v_old ->> 'fecha')::date)
                   else 'Día bloqueado: ' || public.bit_dia((v_new ->> 'fecha')::date) || E'\nMotivo: ' || (v_new ->> 'motivo')
                        || E'\nResultado: nadie puede agendar ese día.' end;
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
    select to_jsonb(c) into v_cita from public.citas c where c.id = (v_ref ->> 'cita_id')::uuid;
    if tg_op = 'INSERT' then
      v_resumen := 'Solicitud de cambio de cita: ' || coalesce(public.bit_cita(v_cita), 'cita')
        || E'\nQuién la pidió: el proveedor'
        || E'\nMotivo: ' || coalesce(nullif(v_new ->> 'motivo', ''), 'no se indicó')
        || coalesce(E'\nFecha que prefiere: ' || public.bit_dia((v_new ->> 'fecha_preferida')::date), '');
    else
      v_resumen := 'Solicitud de cambio de cita ' || case v_new ->> 'estado' when 'atendida' then 'atendida' when 'rechazada' then 'rechazada' else v_new ->> 'estado' end
        || ': ' || coalesce(public.bit_cita(v_cita), 'cita')
        || E'\nMotivo del proveedor: ' || coalesce(nullif(v_new ->> 'motivo', ''), 'no se indicó')
        || coalesce(E'\nRespuesta del CEDIS: ' || nullif(v_new ->> 'respuesta', ''), '');
    end if;
  elsif tg_table_name = 'feriados' then
    v_accion  := case when v_new ->> 'abierto' = 'true' then 'feriado_abierto' else 'feriado_cerrado' end;
    v_resumen := case when v_new ->> 'abierto' = 'true' then 'Feriado abierto para citas: ' else 'Feriado cerrado: ' end
                 || public.bit_dia((v_new ->> 'fecha')::date) || ' (' || (v_new ->> 'nombre') || ')'
                 || case when v_new ->> 'abierto' = 'true' then E'\nResultado: ese día sí se pueden agendar citas.' else E'\nResultado: ese día vuelve a estar bloqueado.' end;
  elsif tg_table_name = 'bloqueos_horas' then
    v_accion  := case tg_op when 'DELETE' then 'horas_desbloqueadas' else 'horas_bloqueadas' end;
    v_resumen := case tg_op
                   when 'DELETE' then 'Horario desbloqueado: ' || public.bit_dia((v_old ->> 'fecha')::date) || ', ' || public.bit_horario((v_old ->> 'hora')::int, 1, false)
                   else 'Horario bloqueado: ' || public.bit_dia((v_new ->> 'fecha')::date) || ', ' || public.bit_horario((v_new ->> 'hora')::int, 1, false)
                        || E'\nMotivo: ' || (v_new ->> 'motivo') end;
  elsif tg_table_name = 'cupos_dia' then
    v_accion  := case tg_op when 'DELETE' then 'cupo_dia_quitado' else 'cupo_dia_fijado' end;
    v_resumen := case tg_op
                   when 'DELETE' then 'Cupo del día restablecido: ' || public.bit_dia((v_old ->> 'fecha')::date) || E'\nResultado: vuelve a aplicar el cupo normal.'
                   else 'Cupo especial del día: ' || public.bit_dia((v_new ->> 'fecha')::date)
                        || E'\nCupo fijado: ' || (v_new ->> 'cupo') || ' proveedor(es)'
                        || E'\nMotivo: ' || (v_new ->> 'motivo') end;
  elsif tg_table_name = 'citas_config' then
    v_det := '';
    foreach k in array array['horas_bloques', 'turnos_volumen', 'max_basicos_lun_mie', 'max_volumen_jue_vie', 'dias_min_anticipacion', 'dias_max_anticipacion', 'max_citas_activas'] loop
      if v_old -> k is distinct from v_new -> k then
        v_det := v_det || E'\n' || case k when 'horas_bloques' then 'Horarios de inicio' when 'turnos_volumen' then 'Turnos de volumen (hora de inicio)'
                   when 'max_basicos_lun_mie' then 'Cupo de básicos (lunes a miércoles)' when 'max_volumen_jue_vie' then 'Cupo de volumen (jueves y viernes)'
                   when 'dias_min_anticipacion' then 'Anticipación mínima (días)' when 'dias_max_anticipacion' then 'Anticipación máxima (días)'
                   else 'Citas activas por proveedor' end
                 || ': ' || (v_old ->> k) || ' → ' || (v_new ->> k);
      end if;
    end loop;
    v_resumen := 'Configuración del módulo de citas modificada' || v_det;
  end if;

  insert into public.auditoria (actor_id, actor_nombre, actor_rol, accion, tabla, registro_id, resumen, antes, despues)
  values (v_actor, coalesce(v_nombre, case when v_actor is null then 'Sistema' end), v_rol,
          v_accion, tg_table_name, coalesce(v_ref ->> 'id', v_ref ->> 'fecha'), v_resumen, v_old, v_new);
  return null;
end $$;

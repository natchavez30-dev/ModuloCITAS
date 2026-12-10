-- Paso 1 de 2: un valor nuevo de enum no se puede usar en la misma transacción en que se crea,
-- por eso va en su propia migración.
alter type public.estado_cita add value if not exists 'pendiente';

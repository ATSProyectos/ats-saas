-- ============================================================================
-- ATS SAAS · Fase 4 · Conciliación de facturas emitidas contra pagos recibidos
--
-- El importador de cartola ya guarda los abonos en cartola_movimientos; hasta
-- ahora solo se usaban los cargos (gastos) y los abonos quedaban ahí sin leer.
-- Esta migración los conecta con las ventas por cobrar.
--
-- Tres cosas que el modelo tiene que soportar, porque así paga la gente:
--
--   1. Un abono paga VARIAS facturas. El cliente junta lo del mes y transfiere
--      una vez. Por eso la relación es muchos a muchos, no una columna.
--   2. Una factura se paga en DOS abonos. Pasa con los clientes grandes: un
--      anticipo y el saldo. Por eso hay monto_aplicado y no un booleano.
--   3. Hay abonos que NO son pagos de clientes: aportes del socio, intereses,
--      traspasos entre cuentas propias. Esos se reconocen con las mismas
--      reglas_clasificacion que ya filtran los cargos (destino = 'excluir').
--
-- ventas_servicios.fecha_pago sigue siendo la fuente de verdad de "está
-- cobrada": un trigger la mantiene en sincronía con lo conciliado, y se puede
-- seguir llenando a mano cuando el pago no pasa por una cartola que tengamos.
-- ============================================================================

-- --- RUT y alias del cliente --------------------------------------------------
-- El banco identifica al pagador por RUT; nosotros lo teníamos solo por nombre.
-- Las dos columnas se llenan solas: al confirmar un calce, el RUT de la glosa
-- queda guardado en el cliente y el próximo pago se reconoce sin intervención.
-- Es el mismo criterio de reglas_clasificacion: el sistema aprende una vez.

alter table public.clientes
  add column rut text unique,
  add column alias text;

comment on column public.clientes.rut is
  'RUT sin puntos ni guion (ej. 760248835). Lo aprende la conciliación: al confirmar un calce se guarda el RUT que venía en la glosa del abono.';
comment on column public.clientes.alias is
  'Fragmento de glosa con que el banco nombra a este cliente, cuando difiere del nombre. Se usa solo si no hay RUT.';

-- --- Calces confirmados --------------------------------------------------------

create table public.conciliacion_pagos (
  id uuid primary key default gen_random_uuid(),
  movimiento_id uuid not null
    references public.cartola_movimientos (id) on delete cascade,
  venta_id uuid not null
    references public.ventas_servicios (id) on delete cascade,
  monto_aplicado numeric(14, 2) not null check (monto_aplicado > 0),
  -- Cómo se llegó al calce. Sirve para auditar: si algo quedó mal cobrado,
  -- lo primero que se revisa son los 'combinacion' y los 'manual'.
  metodo text not null default 'manual'
    check (metodo in ('exacto', 'combinacion', 'parcial', 'manual')),
  nota text,
  confirmado_por uuid references public.profiles (id),
  created_at timestamptz not null default now(),
  -- Un abono se aplica una sola vez a cada factura; si se paga en dos partes,
  -- son dos abonos distintos.
  unique (movimiento_id, venta_id)
);

create index on public.conciliacion_pagos (venta_id);
create index on public.conciliacion_pagos (movimiento_id);

comment on table public.conciliacion_pagos is
  'Qué abono bancario pagó qué factura y por cuánto. Un abono puede pagar varias facturas y una factura puede recibir varios abonos.';

create trigger audit_conciliacion_pagos
  after insert or update or delete on public.conciliacion_pagos
  for each row execute procedure public.audit_trigger_fn();

-- --- fecha_pago se mantiene sola ------------------------------------------------
-- Una factura queda cobrada cuando lo aplicado alcanza su total. La tolerancia
-- de $100 absorbe el redondeo del IVA y las comisiones chicas del banco; un
-- pago realmente parcial nunca cae a $100 del total.
--
-- La fecha que queda es la del último abono: es el día en que la plata entró.

-- p_desde_calce distingue los dos casos que se confunden fácil:
--
--   true   lo llama el trigger: un calce se creó, cambió o se borró, así que
--          la conciliación es dueña de esta fecha_pago y la deja como
--          corresponda, incluso dejándola en null si el calce se deshizo.
--   false  lo llama alguien a mano sobre una venta cualquiera. Si no hay
--          ningún calce encima, la fecha pudo digitarse (un pago en efectivo,
--          una cartola que no tenemos) y no se toca.
--
-- El riesgo asimétrico decide: dejar una factura marcada como cobrada cuando el
-- calce se deshizo es plata que se deja de cobrar en silencio. Borrar una fecha
-- digitada se nota al revisar cobranza y se vuelve a escribir.
create function public.sincronizar_fecha_pago_venta(
  p_venta_id uuid,
  p_desde_calce boolean default false
)
returns void
language plpgsql
as $$
declare
  v_total numeric(14, 2);
  v_aplicado numeric(14, 2);
  v_ultimo date;
begin
  select total into v_total
  from public.ventas_servicios where id = p_venta_id;

  if v_total is null then
    return;
  end if;

  select coalesce(sum(cp.monto_aplicado), 0), max(cm.fecha)
    into v_aplicado, v_ultimo
  from public.conciliacion_pagos cp
  join public.cartola_movimientos cm on cm.id = cp.movimiento_id
  where cp.venta_id = p_venta_id;

  if v_aplicado >= v_total - 100 then
    update public.ventas_servicios
    set fecha_pago = v_ultimo
    where id = p_venta_id and fecha_pago is distinct from v_ultimo;
  elsif p_desde_calce or v_aplicado > 0 then
    update public.ventas_servicios
    set fecha_pago = null
    where id = p_venta_id and fecha_pago is not null;
  end if;
end;
$$;

create function public.conciliacion_pagos_sync()
returns trigger
language plpgsql
as $$
begin
  if tg_op = 'DELETE' then
    perform public.sincronizar_fecha_pago_venta(old.venta_id, true);
    return old;
  end if;

  perform public.sincronizar_fecha_pago_venta(new.venta_id, true);
  if tg_op = 'UPDATE' and old.venta_id is distinct from new.venta_id then
    perform public.sincronizar_fecha_pago_venta(old.venta_id, true);
  end if;
  return new;
end;
$$;

create trigger sync_fecha_pago_conciliacion
  after insert or update or delete on public.conciliacion_pagos
  for each row execute procedure public.conciliacion_pagos_sync();

-- --- RLS ------------------------------------------------------------------------

alter table public.conciliacion_pagos enable row level security;

create policy "conciliacion_select_authenticated"
  on public.conciliacion_pagos for select
  using (auth.uid() is not null);

create policy "conciliacion_insert_admin_operador"
  on public.conciliacion_pagos for insert
  with check (public.current_user_role() in ('admin', 'operador'));

create policy "conciliacion_update_admin_operador"
  on public.conciliacion_pagos for update
  using (public.current_user_role() in ('admin', 'operador'))
  with check (public.current_user_role() in ('admin', 'operador'));

create policy "conciliacion_delete_admin_operador"
  on public.conciliacion_pagos for delete
  using (public.current_user_role() in ('admin', 'operador'));

-- --- Abonos con saldo por aplicar -----------------------------------------------
-- Lo que entró al banco y todavía no se asignó a ninguna factura. El motor de
-- calce lee de acá.

create view public.v_abonos_pendientes
with (security_invoker = true) as
select
  cm.id,
  cm.fecha,
  cm.glosa,
  cm.monto,
  cm.rut,
  cm.archivo,
  coalesce(apl.aplicado, 0) as aplicado,
  cm.monto - coalesce(apl.aplicado, 0) as por_aplicar,
  coalesce(apl.facturas, 0) as facturas_calzadas
from public.cartola_movimientos cm
left join (
  select movimiento_id, sum(monto_aplicado) as aplicado, count(*) as facturas
  from public.conciliacion_pagos
  group by movimiento_id
) apl on apl.movimiento_id = cm.id
where cm.tipo = 'abono'
  and cm.estado <> 'descartado'
  and cm.monto - coalesce(apl.aplicado, 0) > 100;

comment on view public.v_abonos_pendientes is
  'Abonos de la cartola con saldo sin asignar a facturas. Incluye los que no son pagos de clientes: el filtro por reglas_clasificacion se aplica al proponer calces.';

-- --- Facturas abiertas con su saldo real ----------------------------------------
-- v_cobranza mira fecha_pago, que es todo o nada. Acá importa el saldo: una
-- factura con un abono parcial encima sigue abierta, pero por menos plata.

create view public.v_facturas_abiertas
with (security_invoker = true) as
select
  vs.id,
  vs.cliente_id,
  c.nombre as cliente,
  vs.n_factura,
  vs.fecha_facturacion,
  vs.fecha_servicio,
  vs.total,
  vs.total - coalesce(apl.aplicado, 0) as saldo
from public.ventas_servicios vs
join public.clientes c on c.id = vs.cliente_id
left join (
  select venta_id, sum(monto_aplicado) as aplicado
  from public.conciliacion_pagos
  group by venta_id
) apl on apl.venta_id = vs.id
where vs.fecha_pago is null
  and vs.fecha_facturacion is not null
  and vs.total - coalesce(apl.aplicado, 0) > 100;

comment on view public.v_facturas_abiertas is
  'Facturas emitidas con saldo pendiente, descontando los abonos ya conciliados. Es lo que el motor de calce intenta cruzar contra la cartola.';

-- --- Facturas cobradas, con el detalle de cómo se cobraron ----------------------

create view public.v_cobranza_conciliada
with (security_invoker = true) as
select
  vs.id as venta_id,
  c.nombre as cliente,
  vs.n_factura,
  vs.fecha_facturacion,
  vs.fecha_pago,
  vs.total,
  cp.monto_aplicado,
  cp.metodo,
  cm.id as movimiento_id,
  cm.fecha as fecha_abono,
  cm.glosa,
  cm.monto as monto_abono,
  (vs.fecha_pago - vs.fecha_facturacion) as dias_de_pago
from public.conciliacion_pagos cp
join public.ventas_servicios vs on vs.id = cp.venta_id
join public.clientes c on c.id = vs.cliente_id
join public.cartola_movimientos cm on cm.id = cp.movimiento_id;

comment on view public.v_cobranza_conciliada is
  'Trazabilidad del cobro: qué movimiento bancario pagó cada factura. Es la base para recalibrar clientes.dias_pago con datos reales.';

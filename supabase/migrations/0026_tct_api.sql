-- ============================================================================
-- ATS SAAS · Fase 4 · Consumos TCT desde el web service de Copec
--
-- consumos_combustible se armó para el CSV del portal, que trae guía de
-- despacho y la usa como clave única. El web service NO devuelve guía: entrega
-- el número de FACTURA, que agrupa muchos consumos, no identifica uno.
--
-- Sin otra clave, sincronizar dos veces el mismo período duplicaría cada
-- carga. La clave para las filas que llegan por API es la transacción misma:
-- una tarjeta no puede estar en dos surtidores a la vez.
--
--     (tarjeta, fecha, hora, volumen_litros)
--
-- El volumen va en la clave por si el servicio truncara la hora al minuto.
-- Si alguna vez dos cargas reales colisionaran, el rechazo es el error
-- correcto: contar dos veces el mismo litraje es peor que perder una fila que
-- queda registrada en el log de sincronización.
--
-- Las columnas nuevas son campos que el web service entrega y el CSV no. Dos
-- de ellas no son adorno:
--
--   impuesto_especifico_*  lo que los contadores necesitan para el balance.
--                          Es la razón de usar el endpoint v2 y no el v1.
--   n_factura              amarra el consumo con la factura de Copec, y por
--                          ahí con el XML del SII y el cargo en la cartola.
--                          Son las tres patas del mismo gasto.
-- ============================================================================

alter table public.consumos_combustible
  add column tarjeta text,
  add column n_factura text,
  add column tipo_producto text,
  add column rut_conductor text,
  add column departamento text,
  add column odometro_anterior numeric(12, 1),
  add column km_recorridos numeric(12, 1),
  add column impuesto_especifico_fijo numeric(14, 2),
  add column impuesto_especifico_variable numeric(14, 2),
  -- De dónde salió la fila. Define qué clave única le aplica y permite
  -- distinguir, cuando algo no cuadra, si el dato lo escribió una persona.
  add column origen text not null default 'csv'
    check (origen in ('csv', 'tct_api', 'manual'));

comment on column public.consumos_combustible.tarjeta is
  'Número de tarjeta TCT en formato X-XXXXXX-XXXXX-X-X, tal como lo entrega el web service.';
comment on column public.consumos_combustible.n_factura is
  'Factura de Copec que incluye este consumo. Una factura agrupa muchas cargas: no sirve como clave única.';
comment on column public.consumos_combustible.tipo_producto is
  'TCT, TCT Premium o TAE, traducido desde cdemarctae (3, 1, 9).';
comment on column public.consumos_combustible.impuesto_especifico_fijo is
  'Impuesto específico al combustible, componente fijo. Solo lo entrega el endpoint v2.';
comment on column public.consumos_combustible.origen is
  'csv = informe del portal · tct_api = web service · manual = digitado.';

-- Las cargas del web service se identifican por la transacción.
--
-- El índice NO lleva predicado a propósito, aunque solo aplique a las filas de
-- la API. En Postgres dos NULL no colisionan entre sí, así que las filas del
-- CSV (que no traen tarjeta) quedan fuera del índice solas, sin necesidad de
-- un WHERE. Y eso importa: un índice parcial no se puede usar como destino de
-- un upsert desde PostgREST, porque no hay cómo repetirle el predicado al
-- ON CONFLICT. Con el índice simple, el importador puede pedir
-- "no dupliques" y la base lo entiende.
create unique index consumos_combustible_trx_unica
  on public.consumos_combustible (tarjeta, fecha, hora, volumen_litros);

comment on index public.consumos_combustible_trx_unica is
  'Evita duplicar consumos al re-sincronizar un período ya traído desde el web service de Copec. No afecta a las filas del CSV: su tarjeta es NULL y los NULL no colisionan.';

create index on public.consumos_combustible (n_factura);
create index on public.consumos_combustible (origen);

-- --- Bitácora de sincronizaciones ---------------------------------------------
-- Copec no tiene ambiente de QA: toda llamada es a producción. Cuando algo
-- sale mal no hay dónde reproducirlo, así que queda escrito qué se pidió, qué
-- llegó y qué se escribió. Sin esto, una sincronización que trajo la mitad de
-- las filas se ve igual que una que funcionó.

create table public.sincronizaciones_tct (
  id uuid primary key default gen_random_uuid(),
  fecha_ini date not null,
  fecha_fin date not null,
  producto text,
  patente text,
  estado text not null check (estado in ('ok', 'error')),
  -- Del mensaje del servicio, no de la excepción HTTP: Copec responde 200 con
  -- id_mensaje = Error y la causa en desc_mensaje.
  mensaje text,
  recibidos integer not null default 0,
  insertados integer not null default 0,
  duplicados integer not null default 0,
  ejecutado_por uuid references public.profiles (id),
  created_at timestamptz not null default now()
);

create index on public.sincronizaciones_tct (created_at desc);

comment on table public.sincronizaciones_tct is
  'Qué se le pidió al web service de Copec y qué devolvió. Es el único rastro: la API solo tiene ambiente de producción.';

-- --- RLS ------------------------------------------------------------------------

alter table public.sincronizaciones_tct enable row level security;

create policy "sync_tct_select_authenticated"
  on public.sincronizaciones_tct for select
  using (auth.uid() is not null);

create policy "sync_tct_insert_admin_operador"
  on public.sincronizaciones_tct for insert
  with check (public.current_user_role() in ('admin', 'operador'));

create policy "sync_tct_delete_admin_only"
  on public.sincronizaciones_tct for delete
  using (public.current_user_role() = 'admin');

-- --- Rendimiento por patente ------------------------------------------------------
-- cdekmlt y cdekmrec llegan calculados por Copec desde el odómetro que digita
-- el conductor en el surtidor. Un odómetro mal tecleado deja un rendimiento
-- absurdo, así que la vista muestra el promedio y también los extremos: si el
-- mínimo o el máximo no tienen sentido, hay una carga con el dato malo.
--
-- OJO con el denominador de km_por_litro: solo entran los litros de las cargas
-- que además traen kilómetros. Los km solo vienen por el web service; las
-- filas del CSV y las digitadas a mano no los tienen. Si se dividiera por el
-- total de litros, cada carga sin km empujaría el rendimiento hacia abajo y el
-- número quedaría sistemáticamente malo justo donde conviven las dos fuentes,
-- que es el caso normal de esta empresa.
--
-- cargas_con_km dice sobre cuántas cargas se calculó, para saber si el
-- rendimiento es representativo del mes o de dos cargas sueltas.

create view public.v_rendimiento_combustible
with (security_invoker = true) as
select
  cc.patente,
  date_trunc('month', cc.fecha)::date as mes,
  count(*) as cargas,
  count(*) filter (where cc.km_recorridos is not null) as cargas_con_km,
  sum(cc.volumen_litros) as litros,
  sum(cc.monto) as monto,
  sum(cc.km_recorridos) as km,
  case
    when sum(cc.volumen_litros) filter (where cc.km_recorridos is not null) > 0
    then round(
      sum(cc.km_recorridos)
      / sum(cc.volumen_litros) filter (where cc.km_recorridos is not null),
      2)
  end as km_por_litro,
  min(cc.rendimiento_km_litro) as rendimiento_min,
  max(cc.rendimiento_km_litro) as rendimiento_max,
  sum(coalesce(cc.impuesto_especifico_fijo, 0)
      + coalesce(cc.impuesto_especifico_variable, 0)) as impuesto_especifico
from public.consumos_combustible cc
where cc.patente is not null
group by 1, 2;

comment on view public.v_rendimiento_combustible is
  'Rendimiento y costo de combustible por patente y mes. km_por_litro se calcula solo sobre las cargas que traen kilómetros (las del web service); el mínimo y el máximo delatan odómetros mal digitados en el surtidor.';

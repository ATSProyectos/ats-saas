import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import type { Regla } from "../cartola/reglas";
import { patronSugerido } from "../cartola/reglas";
import {
  proponerCalces,
  resumirPropuestas,
  type AbonoPendiente,
  type ClienteConocido,
  type FacturaAbierta,
} from "./matching";
import { ConfirmarTodo } from "./confirmar-todo";
import { PropuestaFila } from "./propuesta-fila";

const money = new Intl.NumberFormat("es-CL", {
  style: "currency",
  currency: "CLP",
  maximumFractionDigits: 0,
});

export default async function ConciliacionPage() {
  const supabase = await createClient();

  const [{ data: abonos }, { data: facturas }, { data: clientes }, { data: reglas }, { data: conciliados }] =
    await Promise.all([
      supabase
        .from("v_abonos_pendientes")
        .select("id, fecha, glosa, monto, rut, por_aplicar")
        .order("fecha", { ascending: false }),
      supabase
        .from("v_facturas_abiertas")
        .select("id, cliente_id, cliente, n_factura, fecha_facturacion, fecha_servicio, total, saldo"),
      supabase.from("clientes").select("id, nombre, rut, alias").order("nombre"),
      supabase
        .from("reglas_clasificacion")
        .select("id, patron, etiqueta, proveedor, destino, categoria_costo_id, con_iva, nota"),
      supabase
        .from("v_cobranza_conciliada")
        .select("venta_id, cliente, n_factura, fecha_pago, monto_aplicado, metodo, fecha_abono, glosa")
        .order("fecha_abono", { ascending: false })
        .limit(40),
    ]);

  const listaAbonos = ((abonos ?? []) as AbonoPendiente[]).map((a) => ({
    ...a,
    monto: Number(a.monto),
    por_aplicar: Number(a.por_aplicar),
  }));
  const listaFacturas = ((facturas ?? []) as FacturaAbierta[]).map((f) => ({
    ...f,
    total: Number(f.total),
    saldo: Number(f.saldo),
  }));

  const propuestas = proponerCalces(
    listaAbonos,
    listaFacturas,
    (clientes ?? []) as ClienteConocido[],
    (reglas ?? []) as Regla[],
  );

  const resumen = resumirPropuestas(propuestas);

  // De más nuevo a más viejo para revisar, pero las que piden decisión arriba.
  const orden = { baja: 0, media: 1, alta: 2 } as const;
  const visibles = [...propuestas].sort((a, b) => {
    if (a.excluido !== b.excluido) return a.excluido ? 1 : -1;
    if (orden[a.confianza] !== orden[b.confianza]) {
      return orden[a.confianza] - orden[b.confianza];
    }
    return b.abono.fecha.localeCompare(a.abono.fecha);
  });

  const porConfirmar = propuestas
    .filter((p) => !p.excluido && p.confianza === "alta" && p.facturas.length > 0)
    .map((p) => ({
      movimiento_id: p.abono.id,
      aplicaciones: p.facturas.map((f) => ({ venta_id: f.id, monto: f.saldo })),
      metodo: p.metodo,
      cliente_id: p.cliente_id,
      rut_a_aprender: p.rut_a_aprender,
    }));

  const sinRut = ((clientes ?? []) as ClienteConocido[]).filter((c) => !c.rut).length;

  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Conciliación de pagos</h1>
        <p className="text-sm text-gray-500">
          Cruza los abonos de la cartola contra las facturas emitidas. El sistema
          propone el calce; nada se da por cobrado sin que lo confirmes.
        </p>
      </div>

      <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
        <Tarjeta label="Abonos por conciliar" valor={String(resumen.total - resumen.excluidos)} />
        <Tarjeta
          label="Calce seguro"
          valor={String(resumen.listas)}
          detalle={money.format(resumen.montoListas)}
        />
        <Tarjeta label="Por revisar" valor={String(resumen.revisar)} />
        <Tarjeta
          label="Sin calce"
          valor={String(resumen.sinCalce)}
          detalle={money.format(resumen.montoSinCalce)}
        />
      </div>

      {listaAbonos.length === 0 && (
        <p className="rounded-md border border-gray-200 bg-gray-50 px-4 py-3 text-sm text-gray-600">
          No hay abonos por conciliar.{" "}
          <Link href="/cartola" className="font-medium text-gray-900 underline">
            Importa una cartola
          </Link>{" "}
          y los pagos recibidos aparecerán acá para cruzarlos con las facturas.
        </p>
      )}

      {sinRut > 0 && listaAbonos.length > 0 && (
        <p className="rounded-md border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          {sinRut} cliente(s) todavía sin RUT guardado. Mientras no lo tengan, el
          calce depende de que el banco escriba el nombre en la glosa. Cada calce
          que confirmes guarda el RUT y el próximo pago se reconoce solo.
        </p>
      )}

      <div className="rounded-lg border border-gray-200 bg-white">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-gray-200 px-4 py-3">
          <h2 className="text-sm font-semibold text-gray-700">
            Abonos y calce propuesto
          </h2>
          {porConfirmar.length > 0 && (
            <ConfirmarTodo calces={porConfirmar} />
          )}
        </div>

        {visibles.length === 0 ? (
          <p className="px-4 py-6 text-sm text-gray-500">
            Todo conciliado. Los abonos nuevos aparecerán acá al importar la
            próxima cartola.
          </p>
        ) : (
          <ul className="divide-y divide-gray-100">
            {visibles.map((p) => (
              <PropuestaFila
                key={p.abono.id}
                propuesta={p}
                facturasDelCliente={
                  p.cliente_id
                    ? listaFacturas.filter((f) => f.cliente_id === p.cliente_id)
                    : listaFacturas
                }
                patronSugerido={patronSugerido(p.abono)}
              />
            ))}
          </ul>
        )}
      </div>

      {(conciliados ?? []).length > 0 && (
        <div className="rounded-lg border border-gray-200 bg-white">
          <h2 className="border-b border-gray-200 px-4 py-3 text-sm font-semibold text-gray-700">
            Últimos cobros conciliados
          </h2>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="bg-gray-50 text-xs uppercase text-gray-500">
                <tr>
                  <th className="px-3 py-2">Pago</th>
                  <th className="px-3 py-2">Cliente</th>
                  <th className="px-3 py-2">Factura</th>
                  <th className="px-3 py-2">Glosa del banco</th>
                  <th className="px-3 py-2 text-right">Aplicado</th>
                </tr>
              </thead>
              <tbody>
                {(conciliados ?? []).map((c, i) => (
                  <tr key={`${c.venta_id}-${i}`} className="border-t border-gray-100">
                    <td className="px-3 py-2 whitespace-nowrap">{c.fecha_abono}</td>
                    <td className="px-3 py-2">{c.cliente}</td>
                    <td className="px-3 py-2">{c.n_factura ?? "—"}</td>
                    <td className="px-3 py-2 text-gray-500">{c.glosa}</td>
                    <td className="px-3 py-2 text-right font-medium">
                      {money.format(Number(c.monto_aplicado))}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}

function Tarjeta({
  label,
  valor,
  detalle,
}: {
  label: string;
  valor: string;
  detalle?: string;
}) {
  return (
    <div className="rounded-lg border border-gray-200 bg-white p-4">
      <div className="text-xs text-gray-500">{label}</div>
      <div className="mt-1 text-lg font-semibold tracking-tight">{valor}</div>
      {detalle && <div className="text-xs text-gray-500">{detalle}</div>}
    </div>
  );
}

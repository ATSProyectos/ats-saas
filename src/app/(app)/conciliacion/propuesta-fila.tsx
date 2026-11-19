"use client";

import { useState, useTransition } from "react";
import { confirmarCalce, descartarAbono, type CalceAConfirmar } from "./actions";
import type { FacturaAbierta, Propuesta } from "./matching";

const money = new Intl.NumberFormat("es-CL", {
  style: "currency",
  currency: "CLP",
  maximumFractionDigits: 0,
});

const COLOR_CONFIANZA: Record<string, string> = {
  alta: "bg-emerald-50 text-emerald-800 border-emerald-200",
  media: "bg-amber-50 text-amber-900 border-amber-200",
  baja: "bg-gray-50 text-gray-600 border-gray-200",
};

const ETIQUETA_CONFIANZA: Record<string, string> = {
  alta: "Calce seguro",
  media: "Revisar",
  baja: "Sin calce",
};

export function PropuestaFila({
  propuesta,
  facturasDelCliente,
  patronSugerido,
}: {
  propuesta: Propuesta;
  facturasDelCliente: FacturaAbierta[];
  patronSugerido: string;
}) {
  const [pendiente, iniciar] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [abierto, setAbierto] = useState(false);
  const [seleccion, setSeleccion] = useState<string[]>(
    propuesta.facturas.map((f) => f.id),
  );

  const { abono } = propuesta;
  const elegidas = facturasDelCliente.filter((f) => seleccion.includes(f.id));
  const sumaElegida = elegidas.reduce((t, f) => t + f.saldo, 0);
  const diferencia = abono.por_aplicar - sumaElegida;

  function aplicar() {
    setError(null);
    // Si lo elegido pasa del abono, el excedente se recorta en la última
    // factura: queda como pago parcial en vez de inventar plata que no entró.
    let restante = abono.por_aplicar;
    const aplicaciones = elegidas.map((f) => {
      const monto = Math.min(f.saldo, restante);
      restante -= monto;
      return { venta_id: f.id, monto };
    });

    const calce: CalceAConfirmar = {
      movimiento_id: abono.id,
      aplicaciones: aplicaciones.filter((a) => a.monto > 0),
      metodo:
        aplicaciones.length > 1
          ? "combinacion"
          : diferencia > 0 || sumaElegida > abono.por_aplicar
            ? "parcial"
            : "exacto",
      cliente_id: propuesta.cliente_id,
      rut_a_aprender: propuesta.rut_a_aprender,
    };

    iniciar(async () => {
      const r = await confirmarCalce(calce);
      if (r.error) setError(r.error);
    });
  }

  function descartar() {
    setError(null);
    iniciar(async () => {
      const r = await descartarAbono(abono.id, {
        patron: patronSugerido,
        etiqueta: "No es pago de cliente",
      });
      if (r.error) setError(r.error);
    });
  }

  return (
    <li className="px-4 py-3">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm font-medium tabular-nums">
              {money.format(abono.por_aplicar)}
            </span>
            <span className="text-xs text-gray-500">{abono.fecha}</span>
            {!propuesta.excluido && (
              <span
                className={`rounded border px-1.5 py-0.5 text-[11px] font-medium ${
                  COLOR_CONFIANZA[propuesta.confianza]
                }`}
              >
                {ETIQUETA_CONFIANZA[propuesta.confianza]}
              </span>
            )}
            {propuesta.excluido && (
              <span className="rounded border border-gray-200 bg-gray-50 px-1.5 py-0.5 text-[11px] text-gray-500">
                No es cobranza
              </span>
            )}
            {propuesta.cliente && (
              <span className="text-xs font-medium text-gray-700">
                {propuesta.cliente}
              </span>
            )}
          </div>

          <p className="mt-1 truncate text-xs text-gray-500" title={abono.glosa}>
            {abono.glosa}
          </p>
          <p className="mt-1 text-xs text-gray-600">{propuesta.motivo}</p>

          {propuesta.facturas.length > 0 && !abierto && (
            <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-gray-600">
              {propuesta.facturas.map((f) => (
                <li key={f.id} className="tabular-nums">
                  Factura {f.n_factura ?? "s/n"} · {f.fecha_facturacion} ·{" "}
                  {money.format(f.saldo)}
                </li>
              ))}
            </ul>
          )}

          {error && <p className="mt-2 text-xs text-red-600">{error}</p>}
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-2">
          {!propuesta.excluido && (
            <>
              <button
                type="button"
                onClick={() => setAbierto((v) => !v)}
                className="rounded-md border border-gray-300 px-2.5 py-1.5 text-xs font-medium text-gray-700"
              >
                {abierto ? "Cerrar" : "Elegir facturas"}
              </button>
              {propuesta.facturas.length > 0 && !abierto && (
                <button
                  type="button"
                  disabled={pendiente}
                  onClick={aplicar}
                  className="rounded-md bg-gray-900 px-2.5 py-1.5 text-xs font-medium text-white disabled:opacity-50"
                >
                  {pendiente ? "…" : "Confirmar"}
                </button>
              )}
            </>
          )}
          <button
            type="button"
            disabled={pendiente}
            onClick={descartar}
            title="Deja de pedir atención y aprende la regla para los próximos abonos iguales"
            className="rounded-md border border-gray-300 px-2.5 py-1.5 text-xs text-gray-600 disabled:opacity-50"
          >
            Descartar
          </button>
        </div>
      </div>

      {abierto && (
        <div className="mt-3 rounded-md border border-gray-200 bg-gray-50 p-3">
          {facturasDelCliente.length === 0 ? (
            <p className="text-xs text-gray-500">
              No hay facturas abiertas para asignar.
            </p>
          ) : (
            <>
              <p className="mb-2 text-xs text-gray-600">
                {propuesta.cliente
                  ? `Facturas abiertas de ${propuesta.cliente}:`
                  : "Todas las facturas abiertas:"}
              </p>
              <ul className="flex flex-col gap-1">
                {facturasDelCliente.map((f) => (
                  <li key={f.id}>
                    <label className="flex cursor-pointer items-center gap-2 text-xs">
                      <input
                        type="checkbox"
                        checked={seleccion.includes(f.id)}
                        onChange={(e) =>
                          setSeleccion((prev) =>
                            e.target.checked
                              ? [...prev, f.id]
                              : prev.filter((id) => id !== f.id),
                          )
                        }
                      />
                      <span className="tabular-nums">
                        {f.cliente} · Factura {f.n_factura ?? "s/n"} ·{" "}
                        {f.fecha_facturacion} · {money.format(f.saldo)}
                      </span>
                    </label>
                  </li>
                ))}
              </ul>

              <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-gray-200 pt-2 text-xs">
                <span className="tabular-nums text-gray-600">
                  Elegido {money.format(sumaElegida)} de{" "}
                  {money.format(abono.por_aplicar)}
                  {diferencia !== 0 && (
                    <strong className="ml-1 font-medium text-gray-900">
                      ({diferencia > 0 ? "sobran " : "faltan "}
                      {money.format(Math.abs(diferencia))})
                    </strong>
                  )}
                </span>
                <button
                  type="button"
                  disabled={pendiente || elegidas.length === 0}
                  onClick={aplicar}
                  className="rounded-md bg-gray-900 px-2.5 py-1.5 text-xs font-medium text-white disabled:opacity-50"
                >
                  {pendiente ? "Aplicando…" : "Aplicar calce"}
                </button>
              </div>
            </>
          )}
        </div>
      )}
    </li>
  );
}

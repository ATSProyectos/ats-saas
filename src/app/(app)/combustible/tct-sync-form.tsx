"use client";

import { useState, useTransition } from "react";
import { sincronizarTct, type ResultadoSync } from "./tct-actions";

/** Primer día del mes pasado y último del mes pasado, que es lo que se pide. */
function periodoPorDefecto() {
  const hoy = new Date();
  const inicio = new Date(hoy.getFullYear(), hoy.getMonth() - 1, 1);
  const fin = new Date(hoy.getFullYear(), hoy.getMonth(), 0);
  const iso = (d: Date) =>
    `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(
      d.getDate(),
    ).padStart(2, "0")}`;
  return { ini: iso(inicio), fin: iso(fin) };
}

export function TctSyncForm({ configurado }: { configurado: boolean }) {
  const inicial = periodoPorDefecto();
  const [fechaIni, setFechaIni] = useState(inicial.ini);
  const [fechaFin, setFechaFin] = useState(inicial.fin);
  const [producto, setProducto] = useState("");
  const [patente, setPatente] = useState("");
  const [resultado, setResultado] = useState<ResultadoSync | null>(null);
  const [pendiente, iniciar] = useTransition();

  return (
    <div className="rounded-lg border border-gray-200 bg-white p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="text-sm font-semibold text-gray-700">
            Traer consumos desde Copec TCT
          </h2>
          <p className="mt-0.5 text-xs text-gray-500">
            Consulta el web service de Copec y guarda los consumos del período.
            Volver a traer un período ya cargado no duplica nada.
          </p>
        </div>
      </div>

      {!configurado && (
        <p className="mt-3 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
          Falta configurar las credenciales de Copec en Vercel
          (TCT_RUT_CLIENTE, TCT_USUARIO, TCT_PASSWORD, TCT_USER_KEY). Mientras
          tanto esta sincronización no puede ejecutarse.
        </p>
      )}

      <div className="mt-3 grid grid-cols-2 gap-3 md:grid-cols-4">
        <label className="flex flex-col gap-1 text-xs text-gray-600">
          Desde
          <input
            type="date"
            value={fechaIni}
            onChange={(e) => setFechaIni(e.target.value)}
            className="rounded-md border border-gray-300 px-2 py-1.5 text-sm"
          />
        </label>
        <label className="flex flex-col gap-1 text-xs text-gray-600">
          Hasta
          <input
            type="date"
            value={fechaFin}
            onChange={(e) => setFechaFin(e.target.value)}
            className="rounded-md border border-gray-300 px-2 py-1.5 text-sm"
          />
        </label>
        <label className="flex flex-col gap-1 text-xs text-gray-600">
          Producto
          <select
            value={producto}
            onChange={(e) => setProducto(e.target.value)}
            className="rounded-md border border-gray-300 px-2 py-1.5 text-sm"
          >
            <option value="">Todos</option>
            <option value="TCT">TCT</option>
            <option value="TAE">TAE</option>
          </select>
        </label>
        <label className="flex flex-col gap-1 text-xs text-gray-600">
          Patente (opcional)
          <input
            type="text"
            value={patente}
            placeholder="Todas"
            onChange={(e) => setPatente(e.target.value.toUpperCase())}
            className="rounded-md border border-gray-300 px-2 py-1.5 text-sm"
          />
        </label>
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-3">
        <button
          type="button"
          disabled={pendiente || !configurado}
          onClick={() =>
            iniciar(async () => {
              setResultado(null);
              setResultado(
                await sincronizarTct({
                  fechaIni,
                  fechaFin,
                  producto: producto || undefined,
                  patente: patente || undefined,
                }),
              );
            })
          }
          className="rounded-md bg-gray-900 px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50"
        >
          {pendiente ? "Consultando a Copec…" : "Sincronizar"}
        </button>

        {resultado?.success && (
          <span className="text-xs text-gray-600">
            {resultado.recibidos === 0
              ? "Copec no devolvió consumos en ese período."
              : `${resultado.insertados} nuevos de ${resultado.recibidos} recibidos` +
                (resultado.duplicados
                  ? `, ${resultado.duplicados} ya estaban`
                  : "")}
          </span>
        )}
      </div>

      {resultado?.error && (
        <p className="mt-3 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
          {resultado.error}
        </p>
      )}

      {/* Estas dos advertencias no son decorativas: cada una apunta a filas
          que entraron o quedaron fuera y hay que mirar. */}
      {resultado?.success && (resultado.descuadrados ?? 0) > 0 && (
        <p className="mt-2 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
          En {resultado.descuadrados} consumo(s) el monto no cuadra con litros ×
          precio. Pueden ser descuentos, pero conviene revisarlos contra la
          factura de Copec antes de cargarlos al resultado.
        </p>
      )}
      {resultado?.success && (resultado.sinClave ?? 0) > 0 && (
        <p className="mt-2 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
          {resultado.sinClave} consumo(s) llegaron sin tarjeta, fecha u hora y no
          se guardaron: sin esos datos no hay cómo evitar duplicarlos al volver
          a sincronizar. Quedan en la bitácora.
        </p>
      )}
    </div>
  );
}

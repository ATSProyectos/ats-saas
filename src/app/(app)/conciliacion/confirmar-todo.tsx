"use client";

import { useState, useTransition } from "react";
import { confirmarLote, type CalceAConfirmar } from "./actions";

/**
 * Confirma de una pasada los calces que el motor dio por seguros: RUT o nombre
 * reconocido y monto que cuadra exacto. Los dudosos quedan afuera a propósito.
 */
export function ConfirmarTodo({ calces }: { calces: CalceAConfirmar[] }) {
  const [pendiente, iniciar] = useTransition();
  const [mensaje, setMensaje] = useState<string | null>(null);
  const [confirmando, setConfirmando] = useState(false);

  if (confirmando) {
    return (
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span className="text-gray-600">
          ¿Aplicar {calces.length} calce(s) de confianza alta?
        </span>
        <button
          type="button"
          disabled={pendiente}
          onClick={() =>
            iniciar(async () => {
              const r = await confirmarLote(calces);
              setConfirmando(false);
              setMensaje(
                r.error
                  ? r.error
                  : `${r.confirmados} calce(s) aplicados${
                      r.fallidos ? `, ${r.fallidos} con problemas` : ""
                    }.`,
              );
            })
          }
          className="rounded-md bg-gray-900 px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50"
        >
          {pendiente ? "Aplicando…" : "Sí, aplicar"}
        </button>
        <button
          type="button"
          onClick={() => setConfirmando(false)}
          className="rounded-md border border-gray-300 px-3 py-1.5 text-xs font-medium text-gray-700"
        >
          Cancelar
        </button>
      </div>
    );
  }

  return (
    <div className="flex flex-wrap items-center gap-3">
      {mensaje && <span className="text-xs text-gray-600">{mensaje}</span>}
      <button
        type="button"
        onClick={() => setConfirmando(true)}
        className="rounded-md bg-gray-900 px-3 py-1.5 text-xs font-medium text-white"
      >
        Confirmar {calces.length} calce(s) seguro(s)
      </button>
    </div>
  );
}

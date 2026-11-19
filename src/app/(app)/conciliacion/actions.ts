"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { TOLERANCIA } from "./matching";

export type ResultadoAccion = { error?: string; success?: boolean };

function revalidar() {
  revalidatePath("/conciliacion");
  revalidatePath("/pagos");
  revalidatePath("/ventas");
  revalidatePath("/cartola");
  revalidatePath("/");
}

export type CalceAConfirmar = {
  movimiento_id: string;
  /** Monto a aplicar a cada factura. La suma no puede exceder el abono. */
  aplicaciones: { venta_id: string; monto: number }[];
  metodo: "exacto" | "combinacion" | "parcial" | "manual";
  /** Cliente al que se le guarda el RUT aprendido de la glosa. */
  cliente_id?: string | null;
  rut_a_aprender?: string | null;
  nota?: string | null;
};

/**
 * Aplica un calce: deja registrado qué abono pagó qué facturas.
 *
 * No escribe ventas_servicios.fecha_pago: eso lo hace el trigger de la base a
 * partir de lo aplicado, para que la factura quede cobrada solo cuando la plata
 * efectivamente alcanza. Si mañana se borra el calce, el cobro se deshace solo.
 */
export async function confirmarCalce(calce: CalceAConfirmar): Promise<ResultadoAccion> {
  if (calce.aplicaciones.length === 0) {
    return { error: "No hay facturas que calzar." };
  }

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  // El abono se vuelve a leer de la base: el monto por aplicar que venía del
  // navegador pudo quedar obsoleto si otra pestaña confirmó algo antes.
  const { data: abono, error: errorAbono } = await supabase
    .from("v_abonos_pendientes")
    .select("id, monto, por_aplicar")
    .eq("id", calce.movimiento_id)
    .maybeSingle();

  if (errorAbono) return { error: errorAbono.message };
  if (!abono) {
    return { error: "Este abono ya no tiene saldo por aplicar. Recarga la página." };
  }

  const suma = calce.aplicaciones.reduce((t, a) => t + a.monto, 0);
  if (suma > abono.por_aplicar + TOLERANCIA) {
    return {
      error:
        `No se puede aplicar ${Math.round(suma).toLocaleString("es-CL")} de un abono ` +
        `con ${Math.round(abono.por_aplicar).toLocaleString("es-CL")} disponibles.`,
    };
  }
  if (calce.aplicaciones.some((a) => a.monto <= 0)) {
    return { error: "Todos los montos aplicados deben ser mayores que cero." };
  }

  const { error } = await supabase.from("conciliacion_pagos").insert(
    calce.aplicaciones.map((a) => ({
      movimiento_id: calce.movimiento_id,
      venta_id: a.venta_id,
      monto_aplicado: a.monto,
      metodo: calce.metodo,
      nota: calce.nota ?? null,
      confirmado_por: user?.id,
    })),
  );

  if (error) return { error: error.message };

  // El RUT se aprende recién acá, cuando una persona confirmó que la glosa
  // corresponde a este cliente. Desde el próximo pago el calce es por RUT y no
  // depende de que el banco escriba bien el nombre.
  if (calce.rut_a_aprender && calce.cliente_id) {
    const { error: errorRut } = await supabase
      .from("clientes")
      .update({ rut: calce.rut_a_aprender })
      .eq("id", calce.cliente_id)
      .is("rut", null);

    // Un RUT ya tomado por otro cliente no invalida el calce que sí se guardó.
    if (errorRut) {
      revalidar();
      return {
        success: true,
        error: `Calce guardado, pero el RUT no se pudo asociar: ${errorRut.message}`,
      };
    }
  }

  revalidar();
  return { success: true };
}

/** Confirma de una vez los calces que el motor dio por seguros. */
export async function confirmarLote(calces: CalceAConfirmar[]): Promise<
  ResultadoAccion & { confirmados?: number; fallidos?: number }
> {
  let confirmados = 0;
  const errores: string[] = [];

  for (const calce of calces) {
    const r = await confirmarCalce(calce);
    if (r.success) confirmados++;
    else if (r.error) errores.push(r.error);
  }

  revalidar();

  if (confirmados === 0 && errores.length > 0) {
    return { error: errores[0], fallidos: errores.length };
  }
  return { success: true, confirmados, fallidos: errores.length };
}

/**
 * Marca un abono como algo que no es pago de cliente, para que deje de pedir
 * atención. Opcionalmente guarda la regla, y entonces los próximos abonos
 * iguales se reconocen solos.
 */
export async function descartarAbono(
  movimientoId: string,
  regla?: { patron: string; etiqueta: string; nota?: string },
): Promise<ResultadoAccion> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  const { error } = await supabase
    .from("cartola_movimientos")
    .update({ estado: "descartado" })
    .eq("id", movimientoId);

  if (error) return { error: error.message };

  if (regla?.patron) {
    const { error: errorRegla } = await supabase.from("reglas_clasificacion").upsert(
      {
        patron: regla.patron,
        etiqueta: regla.etiqueta,
        destino: "excluir",
        con_iva: false,
        nota: regla.nota ?? "Aprendida al descartar un abono en la conciliación",
        created_by: user?.id,
      },
      { onConflict: "patron", ignoreDuplicates: true },
    );
    if (errorRegla) {
      revalidar();
      return { success: true, error: `Abono descartado, pero la regla no se guardó: ${errorRegla.message}` };
    }
  }

  revalidar();
  return { success: true };
}

/** Deshace un calce. El trigger devuelve la factura a por cobrar. */
export async function deshacerCalce(movimientoId: string): Promise<ResultadoAccion> {
  const supabase = await createClient();

  const { error } = await supabase
    .from("conciliacion_pagos")
    .delete()
    .eq("movimiento_id", movimientoId);

  if (error) return { error: error.message };

  revalidar();
  return { success: true };
}

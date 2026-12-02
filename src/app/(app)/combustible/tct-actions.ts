"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { consultarConsumos, faltantesDeConfiguracion } from "@/lib/tct/client";
import type { ConsumoTct } from "@/lib/tct/parser";

export type ResultadoSync = {
  error?: string;
  success?: boolean;
  recibidos?: number;
  insertados?: number;
  duplicados?: number;
  descuadrados?: number;
  sinClave?: number;
};

/**
 * Trae los consumos de un período desde el web service de Copec y los guarda.
 *
 * Re-sincronizar un período ya traído no duplica nada: la clave
 * (tarjeta, fecha, hora, volumen_litros) la resuelve la base.
 */
export async function sincronizarTct(opciones: {
  fechaIni: string;
  fechaFin: string;
  producto?: string;
  patente?: string;
}): Promise<ResultadoSync> {
  const faltantes = faltantesDeConfiguracion();
  if (faltantes.length > 0) {
    return {
      error:
        `Falta configurar ${faltantes.join(", ")} en las variables de entorno ` +
        "de Vercel. Las credenciales del portal TCT no se guardan en la aplicación.",
    };
  }

  if (!opciones.fechaIni || !opciones.fechaFin) {
    return { error: "Indica el período que quieres traer." };
  }
  if (opciones.fechaIni > opciones.fechaFin) {
    return { error: "La fecha de inicio es posterior a la de término." };
  }

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  const consulta = await consultarConsumos(opciones);

  // El intento queda escrito aunque falle: es el único rastro que hay, porque
  // Copec no tiene ambiente de pruebas donde reproducir nada.
  async function anotar(
    estado: "ok" | "error",
    datos: { mensaje?: string | null; recibidos?: number; insertados?: number; duplicados?: number },
  ) {
    await supabase.from("sincronizaciones_tct").insert({
      fecha_ini: opciones.fechaIni,
      fecha_fin: opciones.fechaFin,
      producto: opciones.producto || null,
      patente: opciones.patente || null,
      estado,
      mensaje: datos.mensaje ?? null,
      recibidos: datos.recibidos ?? 0,
      insertados: datos.insertados ?? 0,
      duplicados: datos.duplicados ?? 0,
      ejecutado_por: user?.id,
    });
  }

  if (!consulta.ok) {
    await anotar("error", { mensaje: consulta.error });
    revalidatePath("/combustible");
    return { error: consulta.error };
  }

  const consumos = consulta.respuesta.consumos;
  const recibidos = consumos.length;

  if (recibidos === 0) {
    await anotar("ok", { mensaje: "Sin consumos en el período" });
    revalidatePath("/combustible");
    return { success: true, recibidos: 0, insertados: 0, duplicados: 0 };
  }

  // Sin tarjeta, fecha y hora no hay con qué reconocer la transacción, así que
  // volver a sincronizar la duplicaría. Se dejan fuera y se informan: es
  // preferible una fila que falta y se ve, a una que se cuenta dos veces.
  const conClave = consumos.filter((c) => c.tarjeta && c.fecha && c.hora);
  const sinClave = recibidos - conClave.length;

  const { data, error } = await supabase
    .from("consumos_combustible")
    .upsert(conClave.map(aFila), {
      onConflict: "tarjeta,fecha,hora,volumen_litros",
      ignoreDuplicates: true,
    })
    .select("id");

  if (error) {
    await anotar("error", { mensaje: error.message, recibidos });
    revalidatePath("/combustible");
    return { error: error.message };
  }

  const insertados = data?.length ?? 0;
  const duplicados = conClave.length - insertados;
  const descuadrados = conClave.filter((c) => c.monto_descuadrado).length;

  await anotar("ok", { recibidos, insertados, duplicados });

  revalidatePath("/combustible");
  revalidatePath("/eerr");

  return { success: true, recibidos, insertados, duplicados, descuadrados, sinClave };
}

function aFila(c: ConsumoTct) {
  return {
    fecha: c.fecha,
    hora: c.hora,
    patente: c.patente,
    estacion: c.estacion,
    precio_litro: c.precio_litro,
    volumen_litros: c.volumen_litros,
    monto: c.monto ?? 0,
    odometro_km: c.odometro_km,
    rendimiento_km_litro: c.rendimiento_km_litro,
    tarjeta: c.tarjeta,
    n_factura: c.n_factura,
    tipo_producto: c.tipo_producto,
    rut_conductor: c.rut_conductor,
    departamento: c.departamento,
    odometro_anterior: c.odometro_anterior,
    km_recorridos: c.km_recorridos,
    impuesto_especifico_fijo: c.impuesto_especifico_fijo,
    impuesto_especifico_variable: c.impuesto_especifico_variable,
    origen: "tct_api" as const,
  };
}

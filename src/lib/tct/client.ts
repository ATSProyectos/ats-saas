import "server-only";

import { construirEnvelope, leerRespuesta, type RespuestaTct } from "./parser";

/**
 * Cliente del web service de consumos TCT/TAE con impuesto (endpoint v2).
 *
 * Solo corre en el servidor. El usuario y la contraseña del portal TCT viajan
 * dentro del cuerpo del request, así que esto nunca puede ejecutarse en el
 * navegador: "server-only" hace fallar el build si alguien lo importa desde un
 * componente de cliente.
 */

const ENDPOINT = "https://tct-api.copec.cl/v2/WS_consTCTTACNEW/ConsultaTCTWSS";

// Copec no publica un ambiente de QA: esta URL es producción.
const TIMEOUT_MS = 60_000;

export type ConfiguracionTct = {
  rutCliente: string;
  usuario: string;
  password: string;
  userKey: string;
};

export type ResultadoConsulta =
  | { ok: true; respuesta: RespuestaTct }
  | { ok: false; error: string };

/**
 * Lee las credenciales del entorno.
 *
 * No se guardan en la base ni en el código: son las mismas del portal TCT y
 * dan acceso a bloquear tarjetas. Van como variables de entorno en Vercel.
 */
export function leerConfiguracion(): ConfiguracionTct | null {
  const rutCliente = process.env.TCT_RUT_CLIENTE;
  const usuario = process.env.TCT_USUARIO;
  const password = process.env.TCT_PASSWORD;
  const userKey = process.env.TCT_USER_KEY;

  if (!rutCliente || !usuario || !password || !userKey) return null;
  return { rutCliente, usuario, password, userKey };
}

/** Qué falta configurar, para poder decirlo en pantalla sin revelar valores. */
export function faltantesDeConfiguracion(): string[] {
  return (
    [
      ["TCT_RUT_CLIENTE", process.env.TCT_RUT_CLIENTE],
      ["TCT_USUARIO", process.env.TCT_USUARIO],
      ["TCT_PASSWORD", process.env.TCT_PASSWORD],
      ["TCT_USER_KEY", process.env.TCT_USER_KEY],
    ] as const
  )
    .filter(([, valor]) => !valor)
    .map(([nombre]) => nombre);
}

export async function consultarConsumos(opciones: {
  fechaIni: string;
  fechaFin: string;
  producto?: string;
  patente?: string;
}): Promise<ResultadoConsulta> {
  const config = leerConfiguracion();
  if (!config) {
    return {
      ok: false,
      error:
        "Faltan credenciales de Copec TCT: " +
        faltantesDeConfiguracion().join(", ") +
        ". Se configuran como variables de entorno, no en la aplicación.",
    };
  }

  const envelope = construirEnvelope({
    rutCliente: config.rutCliente,
    usuario: config.usuario,
    password: config.password,
    fechaIni: opciones.fechaIni,
    fechaFin: opciones.fechaFin,
    producto: opciones.producto,
    patente: opciones.patente,
  });

  let respuestaHttp: Response;
  try {
    respuestaHttp = await fetch(ENDPOINT, {
      method: "POST",
      headers: {
        // La documentación del v2 solo exige user-key, pero un servicio SOAP
        // necesita igual el Content-Type.
        "Content-Type": "text/xml; charset=utf-8",
        "user-key": config.userKey,
      },
      body: envelope,
      signal: AbortSignal.timeout(TIMEOUT_MS),
      cache: "no-store",
    });
  } catch (e) {
    // El envelope NO se incluye en el mensaje: lleva la contraseña dentro.
    const causa = e instanceof Error ? e.message : String(e);
    return { ok: false, error: `No se pudo conectar con Copec: ${causa}` };
  }

  const cuerpo = await respuestaHttp.text();

  if (!respuestaHttp.ok) {
    // 401 y 500 son los que manda este servicio cuando algo está mal armado;
    // la causa suele venir en el cuerpo, así que se devuelve un trozo.
    return {
      ok: false,
      error:
        `Copec respondió HTTP ${respuestaHttp.status}. ` +
        (respuestaHttp.status === 401
          ? "La user-key o las credenciales del portal no son válidas."
          : `Detalle: ${cuerpo.slice(0, 300)}`),
    };
  }

  const respuesta = leerRespuesta(cuerpo);
  if (!respuesta.ok) {
    return { ok: false, error: respuesta.mensaje ?? "Copec rechazó la consulta." };
  }

  return { ok: true, respuesta };
}

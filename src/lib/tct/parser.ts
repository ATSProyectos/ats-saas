import { XMLParser } from "fast-xml-parser";

/**
 * Armado del envelope y lectura de la respuesta del web service de consumos
 * TCT/TAE con impuesto (endpoint v2 de Copec).
 *
 * Todo lo de este archivo es función pura: no hace red y no toca la base, para
 * poder probarlo contra respuestas de ejemplo. El fetch vive en client.ts.
 *
 * Dos cosas de la documentación que obligan a leer con cuidado:
 *
 *   - El v2 usa nombres de campo en minúscula y sin prefijo, al revés del v1
 *     que los usa en mayúscula con prefijo "con:". Acá se sigue el v2.
 *   - La propia documentación nombra la fecha del consumo de dos maneras
 *     ("fecha_trx" en la tabla de detalle, "cdefchcons" descrito como fecha de
 *     la consulta). Se leen ambas y se prefiere fecha_trx.
 */

export type ConsumoTct = {
  tarjeta: string | null;
  fecha: string | null;
  hora: string | null;
  patente: string | null;
  estacion: string | null;
  codigo_estacion: string | null;
  precio_litro: number | null;
  volumen_litros: number | null;
  monto: number | null;
  odometro_km: number | null;
  odometro_anterior: number | null;
  km_recorridos: number | null;
  rendimiento_km_litro: number | null;
  tipo_producto: string | null;
  departamento: string | null;
  rut_conductor: string | null;
  n_factura: string | null;
  impuesto_especifico_fijo: number | null;
  impuesto_especifico_variable: number | null;
  /**
   * El monto no cuadra con litros x precio. Sirve de alarma: si el servicio
   * devolviera los números con coma decimal o con punto de miles, el monto
   * quedaría mal por un factor de mil y esto lo delata antes de que entre a
   * la base. También caza descuentos y datos sucios del propio Copec.
   */
  monto_descuadrado: boolean;
};

export type RespuestaTct = {
  ok: boolean;
  mensaje: string | null;
  rut_cliente: string | null;
  periodo: string | null;
  consumos: ConsumoTct[];
};

export type ParametrosConsulta = {
  rutCliente: string;
  usuario: string;
  password: string;
  fechaIni: string;
  fechaFin: string;
  /** TCT, TAE, o vacío para ambos. */
  producto?: string;
  patente?: string;
};

/** Un & o un < en la contraseña rompería el XML en silencio. */
function escaparXml(valor: string): string {
  return valor
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

/**
 * Envelope del endpoint v2, con los nombres de campo tal como los documenta
 * Copec para ese servicio.
 *
 * CUIDADO: el resultado lleva la contraseña. No debe escribirse a un log.
 */
export function construirEnvelope(p: ParametrosConsulta): string {
  const campo = (nombre: string, valor: string) =>
    `      <${nombre}>${escaparXml(valor)}</${nombre}>`;

  return [
    '<soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/"',
    '   xmlns:ws="http://www.example.org/WS_consTCTTACNEW/">',
    "  <soapenv:Header/>",
    "  <soapenv:Body>",
    "    <ws:in0>",
    campo("rut_cliente", p.rutCliente),
    campo("producto", p.producto ?? ""),
    campo("fecha_ini", p.fechaIni),
    campo("fecha_fin", p.fechaFin),
    campo("patente", p.patente ?? ""),
    campo("usuario", p.usuario),
    campo("password", p.password),
    "    </ws:in0>",
    "  </soapenv:Body>",
    "</soapenv:Envelope>",
  ].join("\n");
}

const parser = new XMLParser({
  ignoreAttributes: true,
  removeNSPrefix: true,
  // Los valores se dejan como texto: el parseo numérico se hace acá abajo,
  // donde se sabe qué separador decimal puede venir.
  parseTagValue: false,
  trimValues: true,
});

type Nodo = Record<string, unknown>;

function esObjeto(v: unknown): v is Nodo {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/**
 * Busca el primer nodo del árbol que tenga la llave pedida.
 *
 * No se usa una ruta fija (Body > out > ...) porque la documentación no
 * muestra el envelope de respuesta, solo los campos. Buscar por contenido
 * sobrevive a que Copec envuelva la respuesta de otra manera.
 */
function buscarNodoCon(raiz: unknown, llave: string): Nodo | null {
  if (!esObjeto(raiz)) return null;
  if (leerCampo(raiz, llave) !== null) return raiz;

  for (const valor of Object.values(raiz)) {
    const hijos = Array.isArray(valor) ? valor : [valor];
    for (const hijo of hijos) {
      const encontrado = buscarNodoCon(hijo, llave);
      if (encontrado) return encontrado;
    }
  }
  return null;
}

/** Recolecta todos los nodos con ese nombre, a cualquier profundidad. */
function recolectar(raiz: unknown, nombre: string): Nodo[] {
  const salida: Nodo[] = [];
  const objetivo = nombre.toLowerCase();

  function recorrer(nodo: unknown) {
    if (Array.isArray(nodo)) {
      nodo.forEach(recorrer);
      return;
    }
    if (!esObjeto(nodo)) return;

    for (const [llave, valor] of Object.entries(nodo)) {
      if (llave.toLowerCase() === objetivo) {
        // Un solo DETALLE llega como objeto, varios como arreglo. Sin esto,
        // una respuesta de una sola transacción se leería como cero.
        for (const item of Array.isArray(valor) ? valor : [valor]) {
          if (esObjeto(item)) salida.push(item);
        }
      } else {
        recorrer(valor);
      }
    }
  }

  recorrer(raiz);
  return salida;
}

/** Lee un campo sin depender de mayúsculas: la doc mezcla "Hora_trx" y "hora_trx". */
function leerCampo(nodo: Nodo, ...nombres: string[]): string | null {
  for (const nombre of nombres) {
    const objetivo = nombre.toLowerCase();
    for (const [llave, valor] of Object.entries(nodo)) {
      if (llave.toLowerCase() !== objetivo) continue;
      if (valor === null || valor === undefined) return null;
      if (esObjeto(valor) || Array.isArray(valor)) return null;
      const texto = String(valor).trim();
      return texto === "" ? null : texto;
    }
  }
  return null;
}

/**
 * Número desde texto, tolerando separador decimal con punto o con coma.
 *
 * Cuando vienen los dos (1.234,56 o 1,234.56) manda el último: el que queda
 * más a la derecha es el decimal. Con uno solo se asume punto decimal, que es
 * lo normal en una API. Si esa suposición fuera falsa el monto saldría
 * dividido por mil, y para eso existe la verificación contra litros x precio.
 */
export function aNumero(texto: string | null): number | null {
  if (texto === null) return null;

  const limpio = texto.replace(/\s/g, "");
  const ultimoPunto = limpio.lastIndexOf(".");
  const ultimaComa = limpio.lastIndexOf(",");

  let normalizado: string;
  if (ultimoPunto >= 0 && ultimaComa >= 0) {
    normalizado =
      ultimaComa > ultimoPunto
        ? limpio.replace(/\./g, "").replace(",", ".")
        : limpio.replace(/,/g, "");
  } else if (ultimaComa >= 0) {
    normalizado = limpio.replace(",", ".");
  } else {
    normalizado = limpio;
  }

  const n = Number(normalizado);
  return Number.isFinite(n) ? n : null;
}

/** Fecha a YYYY-MM-DD, aceptando los formatos que mezcla la documentación. */
export function aFecha(texto: string | null): string | null {
  if (texto === null) return null;
  const t = texto.trim().split(/[ T]/)[0];

  const iso = t.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (iso) return t;

  const dmy = t.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{2}|\d{4})$/);
  if (dmy) {
    const [, d, m, a] = dmy;
    // Un año de dos dígitos se resuelve al 2000: el servicio no entrega
    // consumos del siglo pasado.
    const anio = a.length === 2 ? `20${a}` : a;
    return `${anio}-${m.padStart(2, "0")}-${d.padStart(2, "0")}`;
  }
  return null;
}

/**
 * Hora a HH:MM:SS. Se normaliza porque forma parte de la clave que evita
 * duplicados: "8:30" y "08:30:00" tienen que ser la misma transacción.
 */
export function aHora(texto: string | null): string | null {
  if (texto === null) return null;
  const m = texto.trim().match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?/);
  if (!m) return null;
  const [, h, min, s] = m;
  return `${h.padStart(2, "0")}:${min}:${s ?? "00"}`;
}

// cdemarctae: con qué producto se hizo la transacción.
const PRODUCTO_POR_MARCA: Record<string, string> = {
  "3": "TCT",
  "1": "TCT Premium",
  "9": "TAE",
};

function rutConductor(nodo: Nodo): string | null {
  const cuerpo = leerCampo(nodo, "rut_conduct");
  if (!cuerpo) return null;
  const dv = leerCampo(nodo, "dig_conduct");
  return dv ? `${cuerpo}-${dv.toLowerCase()}` : cuerpo;
}

function leerConsumo(nodo: Nodo): ConsumoTct {
  const volumen = aNumero(leerCampo(nodo, "cdevolcons"));
  const precio = aNumero(leerCampo(nodo, "cdeprecio"));
  const monto = aNumero(leerCampo(nodo, "cdemoncons"));
  const marca = leerCampo(nodo, "cdemarctae");

  // Tolerancia ancha a propósito: acá no se busca cuadrar al peso sino cazar
  // un error de magnitud. Un monto mal leído por el separador decimal queda
  // mil veces abajo, no un 5%.
  let descuadrado = false;
  if (volumen !== null && precio !== null && monto !== null) {
    const esperado = volumen * precio;
    const margen = Math.max(2, Math.abs(esperado) * 0.05);
    descuadrado = Math.abs(monto - esperado) > margen;
  }

  return {
    tarjeta: leerCampo(nodo, "tarjeta"),
    fecha: aFecha(leerCampo(nodo, "fecha_trx", "cdefchcons")),
    hora: aHora(leerCampo(nodo, "hora_trx", "cdehorcons")),
    patente: leerCampo(nodo, "cdepatcond")?.toUpperCase() ?? null,
    estacion: leerCampo(nodo, "insdesc"),
    codigo_estacion: leerCampo(nodo, "instalacion"),
    precio_litro: precio,
    volumen_litros: volumen,
    monto,
    odometro_km: aNumero(leerCampo(nodo, "cdeodom")),
    odometro_anterior: aNumero(leerCampo(nodo, "cdeodoant")),
    km_recorridos: aNumero(leerCampo(nodo, "cdekmrec")),
    rendimiento_km_litro: aNumero(leerCampo(nodo, "cdekmlt")),
    tipo_producto: marca ? (PRODUCTO_POR_MARCA[marca] ?? marca) : null,
    departamento: leerCampo(nodo, "dptodesc"),
    rut_conductor: rutConductor(nodo),
    n_factura: leerCampo(nodo, "factura"),
    impuesto_especifico_fijo: aNumero(leerCampo(nodo, "iecfijo")),
    impuesto_especifico_variable: aNumero(leerCampo(nodo, "iecvariable")),
    monto_descuadrado: descuadrado,
  };
}

/**
 * Lee la respuesta SOAP.
 *
 * Copec responde HTTP 200 incluso cuando falla: el error viene en id_mensaje
 * y desc_mensaje. Por eso el estado se saca del cuerpo, no del código HTTP.
 */
export function leerRespuesta(xml: string): RespuestaTct {
  const arbol = parser.parse(xml);

  // Un SOAP Fault no trae id_mensaje: hay que mirarlo aparte o el error
  // llegaría como "respuesta sin cabecera", que no dice nada.
  const fault = buscarNodoCon(arbol, "faultstring");
  if (fault) {
    return {
      ok: false,
      mensaje: leerCampo(fault, "faultstring"),
      rut_cliente: null,
      periodo: null,
      consumos: [],
    };
  }

  const cabecera = buscarNodoCon(arbol, "id_mensaje");
  if (!cabecera) {
    return {
      ok: false,
      mensaje: "La respuesta no trae id_mensaje: no es la del servicio esperado.",
      rut_cliente: null,
      periodo: null,
      consumos: [],
    };
  }

  const id = leerCampo(cabecera, "id_mensaje");
  const ok = (id ?? "").toUpperCase() === "OK";

  return {
    ok,
    mensaje: ok ? null : (leerCampo(cabecera, "desc_mensaje") ?? id),
    rut_cliente: leerCampo(cabecera, "rut_cliente"),
    periodo: leerCampo(cabecera, "periodo"),
    // Solo se leen los consumos si el servicio dijo OK: con Error, lo que
    // venga abajo no es confiable.
    consumos: ok ? recolectar(arbol, "DETALLE").map(leerConsumo) : [],
  };
}

import { buscarRegla, normalizar, type Regla } from "../cartola/reglas";

/**
 * Motor de calce entre abonos del banco y facturas por cobrar.
 *
 * Funciones puras, sin Supabase: entran los abonos y las facturas abiertas,
 * salen propuestas con su nivel de confianza. Así se puede probar contra casos
 * reales sin tocar la base, que es justo lo que hace falta acá: una propuesta
 * mal hecha marca como cobrada una factura que no se pagó, y eso se descubre
 * meses después cuando el cliente nunca paga.
 *
 * Ninguna propuesta se aplica sola. Todas pasan por confirmación.
 */

// El redondeo del IVA y las comisiones chicas del banco mueven el monto en
// algunos pesos. $100 absorbe eso sin tragarse un pago realmente parcial.
export const TOLERANCIA = 100;

// Una factura puede estar fechada unos días después del abono por atraso en la
// digitación. Más allá de eso, un pago anterior a la factura es sospechoso.
const DIAS_GRACIA_FACTURA = 5;

// Enumerar subconjuntos es 2^n: con 16 facturas son 65.536 combinaciones, que
// se recorren en milisegundos. Pasado ese punto se toman las más antiguas,
// porque los clientes pagan lo viejo primero.
const MAX_FACTURAS_COMBINACION = 16;

export type AbonoPendiente = {
  id: string;
  fecha: string;
  glosa: string;
  monto: number;
  rut: string | null;
  por_aplicar: number;
};

export type FacturaAbierta = {
  id: string;
  cliente_id: string;
  cliente: string;
  n_factura: string | null;
  fecha_facturacion: string | null;
  fecha_servicio: string;
  total: number;
  saldo: number;
};

export type ClienteConocido = {
  id: string;
  nombre: string;
  rut: string | null;
  alias: string | null;
};

export type Confianza = "alta" | "media" | "baja";

export type Propuesta = {
  abono: AbonoPendiente;
  /** Vacío cuando no se encontró calce: el abono queda para revisión manual. */
  facturas: FacturaAbierta[];
  cliente_id: string | null;
  cliente: string | null;
  metodo: "exacto" | "combinacion" | "parcial" | "manual";
  confianza: Confianza;
  /** Por qué se propone esto. Se muestra en pantalla: el usuario decide. */
  motivo: string;
  /** Diferencia entre el abono y la suma de las facturas. */
  diferencia: number;
  /** El abono no es un pago de cliente (aporte del socio, interés, traspaso). */
  excluido: boolean;
  /** RUT que se aprendería del cliente al confirmar, si todavía no lo tiene. */
  rut_a_aprender: string | null;
  /** Hay más de una combinación que da el mismo monto: no se puede elegir sola. */
  ambiguo: boolean;
};

const MILIS_DIA = 86_400_000;

function dias(desde: string, hasta: string): number {
  return Math.round((Date.parse(hasta) - Date.parse(desde)) / MILIS_DIA);
}

/**
 * Identifica al cliente que pagó. El RUT manda: el banco lo entrega completo
 * mientras el nombre llega truncado alrededor de los 33 caracteres.
 *
 * El nombre solo se usa como respaldo mientras el cliente no tenga RUT
 * guardado, y exige al menos una palabra de 4 letras o más para no calzar
 * "ATS" contra media cartola.
 */
export function identificarCliente(
  abono: { rut: string | null; glosa: string },
  clientes: ClienteConocido[],
): { cliente: ClienteConocido; via: "rut" | "alias" | "nombre" } | null {
  if (abono.rut) {
    const porRut = clientes.find((c) => c.rut === abono.rut);
    if (porRut) return { cliente: porRut, via: "rut" };
  }

  const glosa = normalizar(abono.glosa);

  const porAlias = clientes
    .filter((c) => c.alias && glosa.includes(normalizar(c.alias)))
    .sort((a, b) => (b.alias?.length ?? 0) - (a.alias?.length ?? 0));
  if (porAlias[0]) return { cliente: porAlias[0], via: "alias" };

  // "ATS (Finning)" -> ["finning"]: se descarta el paréntesis, las palabras
  // cortas y "ats", que aparece en casi todos los nombres de esta cartera.
  const candidatos = clientes
    .map((c) => {
      const palabras = normalizar(c.nombre)
        .replace(/[()]/g, " ")
        .split(/\s+/)
        .filter((p) => p.length >= 4 && p !== "spa" && p !== "ltda");
      const calzan = palabras.filter((p) => glosa.includes(p));
      return { cliente: c, palabras, calzan };
    })
    .filter((x) => x.palabras.length > 0 && x.calzan.length === x.palabras.length)
    .sort((a, b) => b.calzan.join("").length - a.calzan.join("").length);

  if (candidatos.length === 1) return { cliente: candidatos[0].cliente, via: "nombre" };
  // Dos clientes distintos calzan con la misma glosa: no se adivina.
  return null;
}

/**
 * Subconjuntos de facturas cuya suma da el monto buscado.
 *
 * Devuelve todas las soluciones encontradas para poder avisar cuando hay más
 * de una: si dos grupos distintos de facturas suman lo mismo, el sistema no
 * tiene cómo saber cuál pagó el cliente y no debe elegir por su cuenta.
 */
export function combinacionesQueSuman(
  facturas: FacturaAbierta[],
  objetivo: number,
  tolerancia = TOLERANCIA,
): FacturaAbierta[][] {
  if (facturas.length === 0) return [];

  // Más antiguas primero: es el orden en que se paga y el que importa si hay
  // que recortar la lista.
  const orden = [...facturas].sort((a, b) =>
    (a.fecha_facturacion ?? a.fecha_servicio).localeCompare(
      b.fecha_facturacion ?? b.fecha_servicio,
    ),
  );
  const universo = orden.slice(0, MAX_FACTURAS_COMBINACION);

  const soluciones: FacturaAbierta[][] = [];
  const actual: FacturaAbierta[] = [];

  // Suma de los saldos que quedan por mirar: si ni tomándolos todos se llega
  // al objetivo, esta rama no puede dar solución.
  const restante: number[] = new Array(universo.length + 1).fill(0);
  for (let i = universo.length - 1; i >= 0; i--) {
    restante[i] = restante[i + 1] + universo[i].saldo;
  }

  function buscar(indice: number, suma: number) {
    if (soluciones.length >= 8) return;
    if (Math.abs(suma - objetivo) <= tolerancia && actual.length > 0) {
      soluciones.push([...actual]);
      return;
    }
    if (indice >= universo.length) return;
    if (suma - objetivo > tolerancia) return;
    if (suma + restante[indice] < objetivo - tolerancia) return;

    actual.push(universo[indice]);
    buscar(indice + 1, suma + universo[indice].saldo);
    actual.pop();

    buscar(indice + 1, suma);
  }

  buscar(0, 0);

  // Menos facturas primero: entre dos grupos que suman lo mismo, el más simple
  // es el más probable. Luego el que incluye la factura más antigua.
  return soluciones.sort((a, b) => {
    if (a.length !== b.length) return a.length - b.length;
    const fa = a[0]?.fecha_facturacion ?? "";
    const fb = b[0]?.fecha_facturacion ?? "";
    return fa.localeCompare(fb);
  });
}

function facturasCobrables(
  facturas: FacturaAbierta[],
  clienteId: string,
  fechaAbono: string,
): FacturaAbierta[] {
  return facturas.filter((f) => {
    if (f.cliente_id !== clienteId) return false;
    if (f.saldo <= TOLERANCIA) return false;
    const emision = f.fecha_facturacion;
    // Sin fecha de facturación no hay cómo saber si ya se podía cobrar.
    if (!emision) return false;
    return dias(emision, fechaAbono) >= -DIAS_GRACIA_FACTURA;
  });
}

/** Un abono de $1.437.738 no es un pago de cliente: es la cuota del camión. */
function esMovimientoPropio(abono: AbonoPendiente, reglas: Regla[]): Regla | null {
  const regla = buscarRegla({ rut: abono.rut, glosa: abono.glosa }, reglas);
  return regla?.destino === "excluir" ? regla : null;
}

export function proponerCalces(
  abonos: AbonoPendiente[],
  facturas: FacturaAbierta[],
  clientes: ClienteConocido[],
  reglas: Regla[],
): Propuesta[] {
  // Los saldos se van descontando: dos abonos no pueden pagar la misma factura
  // dos veces dentro de la misma corrida.
  const saldos = new Map(facturas.map((f) => [f.id, f.saldo]));

  // Del abono más antiguo al más nuevo, que es el orden en que se pagó.
  const orden = [...abonos].sort((a, b) => a.fecha.localeCompare(b.fecha));

  return orden.map((abono) => {
    const base = {
      abono,
      facturas: [] as FacturaAbierta[],
      diferencia: abono.por_aplicar,
      rut_a_aprender: null as string | null,
      ambiguo: false,
    };

    const excluir = esMovimientoPropio(abono, reglas);
    if (excluir) {
      return {
        ...base,
        cliente_id: null,
        cliente: null,
        metodo: "manual" as const,
        confianza: "alta" as const,
        motivo: `No es pago de cliente: ${excluir.etiqueta}${
          excluir.nota ? ` · ${excluir.nota}` : ""
        }`,
        excluido: true,
      };
    }

    const identificado = identificarCliente(abono, clientes);

    if (!identificado) {
      // Sin cliente identificado todavía se puede calzar por monto: si una sola
      // factura abierta de toda la cartera coincide al peso, es ella.
      const porMonto = facturas.filter(
        (f) =>
          Math.abs((saldos.get(f.id) ?? 0) - abono.por_aplicar) <= TOLERANCIA &&
          f.fecha_facturacion &&
          dias(f.fecha_facturacion, abono.fecha) >= -DIAS_GRACIA_FACTURA,
      );

      if (porMonto.length === 1) {
        const f = porMonto[0];
        saldos.set(f.id, 0);
        return {
          ...base,
          facturas: [f],
          cliente_id: f.cliente_id,
          cliente: f.cliente,
          metodo: "exacto" as const,
          confianza: "media" as const,
          motivo:
            `El monto calza exacto con la factura ${f.n_factura ?? "sin número"} de ` +
            `${f.cliente}, pero la glosa no identifica al pagador. Revisar antes de confirmar.`,
          diferencia: abono.por_aplicar - f.saldo,
          excluido: false,
          rut_a_aprender: abono.rut,
        };
      }

      return {
        ...base,
        cliente_id: null,
        cliente: null,
        metodo: "manual" as const,
        confianza: "baja" as const,
        motivo:
          porMonto.length > 1
            ? `${porMonto.length} facturas distintas calzan con este monto y la glosa no dice de quién es. Asignar a mano.`
            : "No se reconoce al pagador en la glosa ni hay una factura con este monto.",
        excluido: false,
      };
    }

    const { cliente, via } = identificado;
    const abiertas = facturasCobrables(facturas, cliente.id, abono.fecha).map((f) => ({
      ...f,
      saldo: saldos.get(f.id) ?? f.saldo,
    }));

    const rutAAprender = abono.rut && !cliente.rut ? abono.rut : null;
    const comoSeIdentifico =
      via === "rut"
        ? `RUT ${abono.rut} en la glosa`
        : via === "alias"
          ? "alias guardado del cliente"
          : "nombre del cliente en la glosa";

    const soluciones = combinacionesQueSuman(abiertas, abono.por_aplicar);

    if (soluciones.length > 0) {
      const elegida = soluciones[0];
      // Dos grupos del mismo tamaño que suman lo mismo: no hay cómo elegir.
      const ambiguo =
        soluciones.length > 1 && soluciones[1].length === elegida.length;

      for (const f of elegida) saldos.set(f.id, 0);

      const suma = elegida.reduce((t, f) => t + f.saldo, 0);
      const unaSola = elegida.length === 1;

      return {
        ...base,
        facturas: elegida,
        cliente_id: cliente.id,
        cliente: cliente.nombre,
        metodo: unaSola ? ("exacto" as const) : ("combinacion" as const),
        confianza: ambiguo ? ("media" as const) : ("alta" as const),
        motivo: ambiguo
          ? `${comoSeIdentifico}. Hay ${soluciones.length} grupos de facturas que suman este monto: se muestra el más probable, conviene verificar cuál pagó.`
          : unaSola
            ? `${comoSeIdentifico} y el monto calza con la factura ${
                elegida[0].n_factura ?? "sin número"
              }.`
            : `${comoSeIdentifico} y el monto calza con ${elegida.length} facturas sumadas.`,
        diferencia: abono.por_aplicar - suma,
        excluido: false,
        rut_a_aprender: rutAAprender,
        ambiguo,
      };
    }

    // Se sabe de quién es la plata pero no qué facturas paga: abono mayor que
    // todo lo abierto (anticipo), menor que la factura más chica (pago parcial)
    // o un monto que no arma ninguna suma. Se aplica a la más antigua.
    const totalAbierto = abiertas.reduce((t, f) => t + f.saldo, 0);
    const masAntigua = abiertas[0];

    if (masAntigua && abono.por_aplicar < masAntigua.saldo - TOLERANCIA) {
      return {
        ...base,
        facturas: [masAntigua],
        cliente_id: cliente.id,
        cliente: cliente.nombre,
        metodo: "parcial" as const,
        confianza: "media" as const,
        motivo:
          `${comoSeIdentifico}. El abono es menor que la factura más antigua ` +
          `(${masAntigua.n_factura ?? "sin número"}): se propone como pago parcial.`,
        diferencia: abono.por_aplicar - masAntigua.saldo,
        excluido: false,
        rut_a_aprender: rutAAprender,
      };
    }

    return {
      ...base,
      cliente_id: cliente.id,
      cliente: cliente.nombre,
      metodo: "manual" as const,
      confianza: "baja" as const,
      motivo:
        abiertas.length === 0
          ? `${comoSeIdentifico}, pero no tiene facturas pendientes. Puede ser un anticipo o una factura que falta cargar.`
          : `${comoSeIdentifico}, pero ninguna combinación de sus ${abiertas.length} facturas abiertas suma este monto (abierto: ${Math.round(totalAbierto).toLocaleString("es-CL")}). Asignar a mano.`,
      excluido: false,
      rut_a_aprender: rutAAprender,
    };
  });
}

/** Resumen para la cabecera de la página. */
export function resumirPropuestas(propuestas: Propuesta[]) {
  const pagos = propuestas.filter((p) => !p.excluido);
  const listas = pagos.filter((p) => p.confianza === "alta" && p.facturas.length > 0);
  const revisar = pagos.filter((p) => p.confianza === "media" && p.facturas.length > 0);
  const sinCalce = pagos.filter((p) => p.facturas.length === 0);

  return {
    total: propuestas.length,
    excluidos: propuestas.length - pagos.length,
    listas: listas.length,
    revisar: revisar.length,
    sinCalce: sinCalce.length,
    montoListas: listas.reduce((t, p) => t + p.abono.por_aplicar, 0),
    montoSinCalce: sinCalce.reduce((t, p) => t + p.abono.por_aplicar, 0),
  };
}

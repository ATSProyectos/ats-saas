import test from "node:test";
import assert from "node:assert/strict";

import {
  combinacionesQueSuman,
  identificarCliente,
  proponerCalces,
  type AbonoPendiente,
  type ClienteConocido,
  type FacturaAbierta,
} from "./matching";
import type { Regla } from "../cartola/reglas";

/**
 * Casos armados con la forma real de las glosas Santander y los clientes del
 * Excel. Lo que se prueba acá es sobre todo lo que NO debe pasar: un calce
 * inventado marca como cobrada una factura que nadie pagó.
 */

const CLIENTES: ClienteConocido[] = [
  { id: "cli-andes", nombre: "Andes Solar", rut: "765432109", alias: null },
  { id: "cli-subcargo", nombre: "Subcargo", rut: null, alias: null },
  { id: "cli-flesan", nombre: "Flesan", rut: null, alias: null },
  { id: "cli-ats-finning", nombre: "ATS (Finning)", rut: null, alias: null },
  { id: "cli-ats-diperk", nombre: "ATS (Diperk)", rut: null, alias: null },
];

const REGLA_SOCIO: Regla = {
  id: "r1",
  patron: "192388589",
  etiqueta: "Mario Aguilera (socio)",
  proveedor: null,
  destino: "excluir",
  categoria_costo_id: null,
  con_iva: false,
  nota: "Aporte o retiro del socio",
};

function factura(over: Partial<FacturaAbierta> & { id: string }): FacturaAbierta {
  const total = over.total ?? 1_000_000;
  return {
    cliente_id: "cli-andes",
    cliente: "Andes Solar",
    n_factura: "1",
    fecha_facturacion: "2026-09-01",
    fecha_servicio: "2026-08-25",
    total,
    saldo: over.saldo ?? total,
    ...over,
  };
}

function abono(over: Partial<AbonoPendiente> & { id: string }): AbonoPendiente {
  const monto = over.monto ?? 1_000_000;
  return {
    fecha: "2026-10-10",
    glosa: "Transf de Andes Solar Spa",
    rut: null,
    monto,
    por_aplicar: over.por_aplicar ?? monto,
    ...over,
  };
}

// --- Identificación del pagador ---------------------------------------------

test("el RUT identifica al cliente aunque la glosa venga truncada", () => {
  const r = identificarCliente(
    { rut: "765432109", glosa: "0765432109 Transf de Andes Sol" },
    CLIENTES,
  );
  assert.equal(r?.cliente.id, "cli-andes");
  assert.equal(r?.via, "rut");
});

test("el nombre en la glosa identifica al cliente cuando no hay RUT guardado", () => {
  const r = identificarCliente({ rut: null, glosa: "Transf de Subcargo Ltda" }, CLIENTES);
  assert.equal(r?.cliente.id, "cli-subcargo");
  assert.equal(r?.via, "nombre");
});

test("no identifica por una palabra corta compartida: ATS no basta", () => {
  // "ATS (Finning)" y "ATS (Diperk)" comparten "ats", que además aparece en
  // cualquier glosa de esta cuenta. Sin la palabra distintiva no hay calce.
  const r = identificarCliente({ rut: null, glosa: "Transf de ATS Spa pago" }, CLIENTES);
  assert.equal(r, null);
});

test("identifica ATS (Finning) solo si la glosa trae Finning", () => {
  const r = identificarCliente({ rut: null, glosa: "Transf de Finning Chile" }, CLIENTES);
  assert.equal(r?.cliente.id, "cli-ats-finning");
});

test("un RUT desconocido no se fuerza contra ningún cliente", () => {
  const r = identificarCliente(
    { rut: "999999999", glosa: "0999999999 Transf de Quien Sea" },
    CLIENTES,
  );
  assert.equal(r, null);
});

// --- Subset sum ---------------------------------------------------------------

test("encuentra la combinación de dos facturas que suma el abono", () => {
  const fs = [
    factura({ id: "f1", total: 1_190_000 }),
    factura({ id: "f2", total: 2_380_000 }),
    factura({ id: "f3", total: 500_000 }),
  ];
  const sols = combinacionesQueSuman(fs, 1_690_000);
  assert.equal(sols.length, 1);
  assert.deepEqual(
    sols[0].map((f) => f.id).sort(),
    ["f1", "f3"],
  );
});

test("absorbe una diferencia de redondeo dentro de la tolerancia", () => {
  const fs = [factura({ id: "f1", total: 1_190_000 })];
  assert.equal(combinacionesQueSuman(fs, 1_189_950).length, 1);
  assert.equal(combinacionesQueSuman(fs, 1_189_000).length, 0);
});

test("prefiere la solución con menos facturas", () => {
  const fs = [
    factura({ id: "grande", total: 1_000_000 }),
    factura({ id: "mitad-a", total: 500_000 }),
    factura({ id: "mitad-b", total: 500_000 }),
  ];
  const sols = combinacionesQueSuman(fs, 1_000_000);
  assert.equal(sols[0].length, 1);
  assert.equal(sols[0][0].id, "grande");
  // Y reporta que había otra manera de llegar al mismo monto.
  assert.ok(sols.length > 1);
});

test("sin solución devuelve vacío en vez de aproximar", () => {
  const fs = [factura({ id: "f1", total: 1_000_000 }), factura({ id: "f2", total: 2_000_000 })];
  assert.deepEqual(combinacionesQueSuman(fs, 1_500_000), []);
});

// --- Propuestas completas ------------------------------------------------------

test("calce exacto por RUT: confianza alta", () => {
  const fs = [factura({ id: "f1", total: 1_190_000, n_factura: "412" })];
  const [p] = proponerCalces(
    [abono({ id: "a1", monto: 1_190_000, rut: "765432109" })],
    fs,
    CLIENTES,
    [],
  );
  assert.equal(p.confianza, "alta");
  assert.equal(p.metodo, "exacto");
  assert.deepEqual(p.facturas.map((f) => f.id), ["f1"]);
  assert.equal(p.diferencia, 0);
});

test("el aporte del socio no se propone como pago de cliente", () => {
  const fs = [factura({ id: "f1", total: 3_000_000 })];
  const [p] = proponerCalces(
    [
      abono({
        id: "a1",
        monto: 3_000_000,
        rut: "192388589",
        glosa: "0192388589 Transf de Mario Aguilera",
      }),
    ],
    fs,
    CLIENTES,
    [REGLA_SOCIO],
  );
  assert.equal(p.excluido, true);
  assert.equal(p.facturas.length, 0);
  assert.match(p.motivo, /No es pago de cliente/);
});

test("un abono no paga una factura emitida después", () => {
  const fs = [factura({ id: "f1", total: 1_000_000, fecha_facturacion: "2026-11-01" })];
  const [p] = proponerCalces(
    [abono({ id: "a1", monto: 1_000_000, rut: "765432109", fecha: "2026-10-01" })],
    fs,
    CLIENTES,
    [],
  );
  assert.equal(p.facturas.length, 0);
  assert.equal(p.confianza, "baja");
});

test("dos abonos no pagan dos veces la misma factura", () => {
  const fs = [factura({ id: "f1", total: 1_000_000 })];
  const ps = proponerCalces(
    [
      abono({ id: "a1", monto: 1_000_000, rut: "765432109", fecha: "2026-10-05" }),
      abono({ id: "a2", monto: 1_000_000, rut: "765432109", fecha: "2026-10-20" }),
    ],
    fs,
    CLIENTES,
    [],
  );
  assert.deepEqual(ps[0].facturas.map((f) => f.id), ["f1"]);
  assert.equal(ps[1].facturas.length, 0, "el segundo abono queda sin calce");
});

test("un abono menor que la factura se propone como pago parcial, no como cobro", () => {
  const fs = [factura({ id: "f1", total: 5_000_000, n_factura: "500" })];
  const [p] = proponerCalces(
    [abono({ id: "a1", monto: 2_000_000, rut: "765432109" })],
    fs,
    CLIENTES,
    [],
  );
  assert.equal(p.metodo, "parcial");
  assert.equal(p.confianza, "media");
  assert.equal(p.diferencia, -3_000_000);
});

test("calce por monto sin pagador identificado queda en confianza media", () => {
  const fs = [factura({ id: "f1", total: 1_234_567 })];
  const [p] = proponerCalces(
    [abono({ id: "a1", monto: 1_234_567, glosa: "Abono varios", rut: null })],
    fs,
    CLIENTES,
    [],
  );
  assert.equal(p.confianza, "media");
  assert.match(p.motivo, /la glosa no identifica al pagador/);
});

test("dos facturas distintas con el mismo monto no se calzan solas", () => {
  const fs = [
    factura({ id: "f1", total: 1_000_000, cliente_id: "cli-andes" }),
    factura({ id: "f2", total: 1_000_000, cliente_id: "cli-flesan", cliente: "Flesan" }),
  ];
  const [p] = proponerCalces(
    [abono({ id: "a1", monto: 1_000_000, glosa: "Abono", rut: null })],
    fs,
    CLIENTES,
    [],
  );
  assert.equal(p.facturas.length, 0);
  assert.match(p.motivo, /2 facturas distintas calzan/);
});

test("aprende el RUT del cliente que todavía no lo tiene", () => {
  const fs = [factura({ id: "f1", total: 800_000, cliente_id: "cli-subcargo", cliente: "Subcargo" })];
  const [p] = proponerCalces(
    [
      abono({
        id: "a1",
        monto: 800_000,
        rut: "761111111",
        glosa: "0761111111 Transf de Subcargo Ltda",
      }),
    ],
    fs,
    CLIENTES,
    [],
  );
  assert.equal(p.cliente_id, "cli-subcargo");
  assert.equal(p.rut_a_aprender, "761111111");
});

test("no reaprende el RUT de un cliente que ya lo tiene", () => {
  const fs = [factura({ id: "f1", total: 800_000 })];
  const [p] = proponerCalces(
    [abono({ id: "a1", monto: 800_000, rut: "765432109" })],
    fs,
    CLIENTES,
    [],
  );
  assert.equal(p.rut_a_aprender, null);
});

test("un pago que junta tres facturas del mes se calza completo", () => {
  const fs = [
    factura({ id: "f1", total: 1_190_000, fecha_facturacion: "2026-09-05", n_factura: "401" }),
    factura({ id: "f2", total: 2_380_000, fecha_facturacion: "2026-09-12", n_factura: "402" }),
    factura({ id: "f3", total: 595_000, fecha_facturacion: "2026-09-20", n_factura: "403" }),
  ];
  const [p] = proponerCalces(
    [abono({ id: "a1", monto: 4_165_000, rut: "765432109", fecha: "2026-10-15" })],
    fs,
    CLIENTES,
    [],
  );
  assert.equal(p.metodo, "combinacion");
  assert.equal(p.confianza, "alta");
  assert.equal(p.facturas.length, 3);
  assert.equal(p.diferencia, 0);
});

test("cliente sin facturas pendientes: se avisa, no se calza", () => {
  const [p] = proponerCalces(
    [abono({ id: "a1", monto: 500_000, rut: "765432109" })],
    [],
    CLIENTES,
    [],
  );
  assert.equal(p.facturas.length, 0);
  assert.match(p.motivo, /no tiene facturas pendientes/);
});

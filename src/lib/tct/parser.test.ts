import test from "node:test";
import assert from "node:assert/strict";

import {
  aFecha,
  aHora,
  aNumero,
  construirEnvelope,
  leerRespuesta,
} from "./parser";

/**
 * Las respuestas de acá están armadas desde la documentación v2.1.1 de Copec,
 * no desde una llamada real: no tenemos credenciales todavía. Por eso el
 * parser busca los nodos por contenido y lee los campos sin distinguir
 * mayúsculas, y por eso estas pruebas insisten en los formatos ambiguos.
 *
 * Cuando llegue la primera respuesta de verdad, hay que pegarla acá como un
 * caso más. Mientras tanto, esto cubre la forma documentada.
 */

const ENVOLTORIO = (interior: string) => `<?xml version="1.0" encoding="UTF-8"?>
<soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/">
  <soapenv:Body>
    <ns1:ConsultaTCTWSSResponse xmlns:ns1="http://www.example.org/WS_consTCTTACNEW/">
      <ns1:out>${interior}</ns1:out>
    </ns1:ConsultaTCTWSSResponse>
  </soapenv:Body>
</soapenv:Envelope>`;

const CABECERA_OK = `
  <id_mensaje>OK</id_mensaje>
  <desc_mensaje></desc_mensaje>
  <rut_cliente>78183895-0</rut_cliente>
  <periodo>Inicio: 2026-11-01 Fin: 2026-11-30</periodo>`;

const DETALLE_UNO = `
  <DETALLE>
    <tarjeta>1-628270-12345-3-2</tarjeta>
    <rut_cliente>78183895-0</rut_cliente>
    <fecha_trx>2026-11-12</fecha_trx>
    <Hora_trx>08:42:17</Hora_trx>
    <cdevolcons>210.45</cdevolcons>
    <cdeprecio>980.5</cdeprecio>
    <cdemoncons>206346.2</cdemoncons>
    <instalacion>SAP-4471</instalacion>
    <insdesc>COPEC TALAGANTE</insdesc>
    <cdepatcond>kjxs-41</cdepatcond>
    <cdeodom>184520</cdeodom>
    <cdeodoant>183870</cdeodoant>
    <cdekmrec>650</cdekmrec>
    <cdekmlt>3.09</cdekmlt>
    <cdemarctae>3</cdemarctae>
    <dptsap>0001</dptsap>
    <dptodesc>FLOTA NORTE</dptodesc>
    <rut_conduct>16517189</rut_conduct>
    <dig_conduct>6</dig_conduct>
    <clisap>CLI-99</clisap>
    <factura>8891234</factura>
    <iecfijo>31250</iecfijo>
    <iecvariable>1480</iecvariable>
  </DETALLE>`;

// --- Envelope ----------------------------------------------------------------

test("el envelope usa los nombres en minuscula del v2", () => {
  const xml = construirEnvelope({
    rutCliente: "78183895-0",
    usuario: "usuario",
    password: "clave",
    fechaIni: "2026-11-01",
    fechaFin: "2026-11-30",
    producto: "TCT",
  });
  assert.match(xml, /<rut_cliente>78183895-0<\/rut_cliente>/);
  assert.match(xml, /<fecha_ini>2026-11-01<\/fecha_ini>/);
  assert.match(xml, /<producto>TCT<\/producto>/);
  // El v1 usaría RUT_CLIENTE con prefijo con:. Este es el v2.
  assert.doesNotMatch(xml, /RUT_CLIENTE/);
  assert.doesNotMatch(xml, /con:/);
});

test("una contrasena con & o < no rompe el XML", () => {
  const xml = construirEnvelope({
    rutCliente: "78183895-0",
    usuario: "usuario",
    password: 'a&b<c>"d\'e',
    fechaIni: "2026-11-01",
    fechaFin: "2026-11-30",
  });
  assert.match(xml, /<password>a&amp;b&lt;c&gt;&quot;d&apos;e<\/password>/);
  // Si el escape fallara, el parser vería etiquetas de más.
  const vueltas = leerRespuesta(xml.replace("soapenv:Envelope", "soapenv:Envelope"));
  assert.equal(vueltas.ok, false);
});

test("producto y patente vacios van como etiqueta vacia, no se omiten", () => {
  const xml = construirEnvelope({
    rutCliente: "78183895-0",
    usuario: "u",
    password: "p",
    fechaIni: "2026-11-01",
    fechaFin: "2026-11-30",
  });
  assert.match(xml, /<producto><\/producto>/);
  assert.match(xml, /<patente><\/patente>/);
});

// --- Conversiones ---------------------------------------------------------------

test("numero con punto decimal", () => {
  assert.equal(aNumero("210.45"), 210.45);
});

test("numero con coma decimal", () => {
  assert.equal(aNumero("210,45"), 210.45);
});

test("numero con miles y decimales: manda el separador de mas a la derecha", () => {
  assert.equal(aNumero("1.234,56"), 1234.56);
  assert.equal(aNumero("1,234.56"), 1234.56);
});

test("numero invalido devuelve null, no NaN", () => {
  assert.equal(aNumero("sin dato"), null);
  assert.equal(aNumero(null), null);
});

test("fecha en los tres formatos que mezcla la documentacion", () => {
  assert.equal(aFecha("2026-11-12"), "2026-11-12");
  assert.equal(aFecha("12/11/2026"), "2026-11-12");
  assert.equal(aFecha("12/11/26"), "2026-11-12");
  assert.equal(aFecha("12-11-2026"), "2026-11-12");
  assert.equal(aFecha("ayer"), null);
});

test("la hora se normaliza porque es parte de la clave de duplicados", () => {
  assert.equal(aHora("8:42"), "08:42:00");
  assert.equal(aHora("08:42:17"), "08:42:17");
  assert.equal(aHora(""), null);
});

// --- Respuesta -------------------------------------------------------------------

test("lee una transaccion completa", () => {
  const r = leerRespuesta(ENVOLTORIO(CABECERA_OK + DETALLE_UNO));
  assert.equal(r.ok, true);
  assert.equal(r.rut_cliente, "78183895-0");
  assert.equal(r.consumos.length, 1);

  const c = r.consumos[0];
  assert.equal(c.tarjeta, "1-628270-12345-3-2");
  assert.equal(c.fecha, "2026-11-12");
  assert.equal(c.hora, "08:42:17");
  assert.equal(c.patente, "KJXS-41", "la patente se normaliza a mayuscula");
  assert.equal(c.estacion, "COPEC TALAGANTE");
  assert.equal(c.volumen_litros, 210.45);
  assert.equal(c.monto, 206346.2);
  assert.equal(c.km_recorridos, 650);
  assert.equal(c.tipo_producto, "TCT");
  assert.equal(c.rut_conductor, "16517189-6");
  assert.equal(c.n_factura, "8891234");
  assert.equal(c.impuesto_especifico_fijo, 31250);
  assert.equal(c.impuesto_especifico_variable, 1480);
  assert.equal(c.monto_descuadrado, false);
});

test("UNA sola transaccion no se lee como cero", () => {
  // fast-xml-parser entrega un objeto cuando hay un solo DETALLE y un arreglo
  // cuando hay varios. Es el error clasico de este parser.
  const uno = leerRespuesta(ENVOLTORIO(CABECERA_OK + DETALLE_UNO));
  const dos = leerRespuesta(ENVOLTORIO(CABECERA_OK + DETALLE_UNO + DETALLE_UNO));
  assert.equal(uno.consumos.length, 1);
  assert.equal(dos.consumos.length, 2);
});

test("cdemarctae se traduce a nombre de producto", () => {
  const premium = DETALLE_UNO.replace(
    "<cdemarctae>3</cdemarctae>",
    "<cdemarctae>1</cdemarctae>",
  );
  const tae = DETALLE_UNO.replace(
    "<cdemarctae>3</cdemarctae>",
    "<cdemarctae>9</cdemarctae>",
  );
  assert.equal(
    leerRespuesta(ENVOLTORIO(CABECERA_OK + premium)).consumos[0].tipo_producto,
    "TCT Premium",
  );
  assert.equal(
    leerRespuesta(ENVOLTORIO(CABECERA_OK + tae)).consumos[0].tipo_producto,
    "TAE",
  );
});

test("un codigo de producto desconocido se guarda tal cual, no se descarta", () => {
  const raro = DETALLE_UNO.replace(
    "<cdemarctae>3</cdemarctae>",
    "<cdemarctae>7</cdemarctae>",
  );
  assert.equal(
    leerRespuesta(ENVOLTORIO(CABECERA_OK + raro)).consumos[0].tipo_producto,
    "7",
  );
});

test("un monto que no cuadra con litros x precio queda marcado", () => {
  // El caso que importa: si el monto viniera con punto de miles y se leyera
  // como decimal, quedaria mil veces abajo. Esto lo caza.
  const malo = DETALLE_UNO.replace(
    "<cdemoncons>206346.2</cdemoncons>",
    "<cdemoncons>206.35</cdemoncons>",
  );
  const c = leerRespuesta(ENVOLTORIO(CABECERA_OK + malo)).consumos[0];
  assert.equal(c.monto_descuadrado, true);
});

test("un descuento chico no marca descuadre", () => {
  const conDescuento = DETALLE_UNO.replace(
    "<cdemoncons>206346.2</cdemoncons>",
    "<cdemoncons>202000</cdemoncons>",
  );
  const c = leerRespuesta(ENVOLTORIO(CABECERA_OK + conDescuento)).consumos[0];
  assert.equal(c.monto_descuadrado, false);
});

test("error del servicio: HTTP 200 pero id_mensaje Error", () => {
  const r = leerRespuesta(
    ENVOLTORIO(`
      <id_mensaje>Error</id_mensaje>
      <desc_mensaje>Cliente no Vigente</desc_mensaje>`),
  );
  assert.equal(r.ok, false);
  assert.equal(r.mensaje, "Cliente no Vigente");
  assert.equal(r.consumos.length, 0);
});

test("con Error no se leen los consumos aunque vengan", () => {
  const r = leerRespuesta(
    ENVOLTORIO(
      `<id_mensaje>Error</id_mensaje><desc_mensaje>Cliente no Existe</desc_mensaje>` +
        DETALLE_UNO,
    ),
  );
  assert.equal(r.ok, false);
  assert.equal(r.consumos.length, 0);
});

test("un SOAP Fault se reporta con su mensaje", () => {
  const fault = `<?xml version="1.0"?>
    <soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/">
      <soapenv:Body>
        <soapenv:Fault>
          <faultcode>soapenv:Server</faultcode>
          <faultstring>Unexpected EOF in prolog</faultstring>
        </soapenv:Fault>
      </soapenv:Body>
    </soapenv:Envelope>`;
  const r = leerRespuesta(fault);
  assert.equal(r.ok, false);
  assert.equal(r.mensaje, "Unexpected EOF in prolog");
});

test("una respuesta que no es del servicio no se toma por vacia", () => {
  const r = leerRespuesta("<html><body>503 Service Unavailable</body></html>");
  assert.equal(r.ok, false);
  assert.match(r.mensaje ?? "", /no trae id_mensaje/);
});

test("consulta sin consumos es exito con lista vacia", () => {
  const r = leerRespuesta(ENVOLTORIO(CABECERA_OK));
  assert.equal(r.ok, true);
  assert.equal(r.consumos.length, 0);
});

test("campos ausentes quedan en null y no rompen la lectura", () => {
  const minimo = `
    <DETALLE>
      <tarjeta>1-628270-12345-3-2</tarjeta>
      <fecha_trx>2026-11-12</fecha_trx>
      <Hora_trx>08:42:17</Hora_trx>
      <cdevolcons>100</cdevolcons>
    </DETALLE>`;
  const c = leerRespuesta(ENVOLTORIO(CABECERA_OK + minimo)).consumos[0];
  assert.equal(c.volumen_litros, 100);
  assert.equal(c.monto, null);
  assert.equal(c.impuesto_especifico_fijo, null);
  assert.equal(c.rut_conductor, null);
  assert.equal(c.monto_descuadrado, false, "sin monto no se puede descuadrar");
});

test("el campo hora se lee aunque venga en minuscula", () => {
  const minuscula = DETALLE_UNO.replace("Hora_trx", "hora_trx").replace(
    "Hora_trx",
    "hora_trx",
  );
  const c = leerRespuesta(ENVOLTORIO(CABECERA_OK + minuscula)).consumos[0];
  assert.equal(c.hora, "08:42:17");
});

test("si falta fecha_trx se cae a cdefchcons", () => {
  const sinTrx = DETALLE_UNO.replace(
    "<fecha_trx>2026-11-12</fecha_trx>",
    "<cdefchcons>2026-11-12</cdefchcons>",
  );
  const c = leerRespuesta(ENVOLTORIO(CABECERA_OK + sinTrx)).consumos[0];
  assert.equal(c.fecha, "2026-11-12");
});

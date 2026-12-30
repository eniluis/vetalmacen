// js/compras.js
import { RANCH_NAMES, state } from "./config.js?v=14";
import {
  buscarProductoPorCodigo,
  buscarProductosPorNombre,
  obtenerAlertasRancho,
  registrarEntradaCompleta,
} from "./inventory.js?v=17";
import { mostrarToast } from "./ui.js?v=13";
import {
  appHooks,
  getSupabaseClientProtocolos,
  normalizarCodigoInternoEscaneado,
  formatoMoneda,
  descargarExcelEstilizado,
} from "./helpers.js?v=2";

let borradorSolicitudItems = [];
let borradorCabecera = {
  ranchoId: "",
  solicitante: "",
  fechaRequerida: "",
  tipoCompra: "NORMAL",
  observacion: "",
  proveedorSugerido: "",
};
let filtroTabCompras = "PENDIENTES"; // PENDIENTES | EN_CAMINO | POR_PAGAR | HISTORIAL
let ordenesRecepcionAbiertas = new Set();

function getDb() {
  const db = getSupabaseClientProtocolos();
  if (!db) {
    mostrarToast("No se encontró conexión activa a Supabase.", "error");
  }
  return db;
}

function generarLoteAutomatico(fechaBase = new Date()) {
  const mesesCortos = [
    "ENE", "FEB", "MAR", "ABR", "MAY", "JUN",
    "JUL", "AGO", "SEP", "OCT", "NOV", "DIC",
  ];
  const semanaDelMes = Math.ceil(fechaBase.getDate() / 7);
  return `LOTE-S${semanaDelMes}-${mesesCortos[fechaBase.getMonth()]}-${fechaBase.getFullYear()}`;
}

/**
 * Calcula la jerarquía de empaque:
 * Caja/Bolsa (piezas_por_caja) -> Envase/Frasco (factor_conversion) -> Unidad base (ml/g/pza)
 */
function obtenerInfoEmpaque(prod) {
  const factorEnvase =
    Number(prod?.factor_conversion || prod?._factor_conversion || 1) > 0
      ? Number(prod?.factor_conversion || prod?._factor_conversion || 1)
      : 1;
  const piezasCaja =
    Number(prod?.piezas_por_caja || prod?._piezas_por_caja || 1) > 0
      ? Number(prod?.piezas_por_caja || prod?._piezas_por_caja || 1)
      : 1;
  const factorTotal = factorEnvase * piezasCaja;

  const uMayoreo = String(
    prod?.unidad_mayoreo || prod?._unidad_mayoreo || "",
  ).trim();
  const uCompra = String(
    prod?.unidad_compra || prod?._unidad_compra || "",
  ).trim();
  const uBase = String(prod?.unidad_medida || "Pieza").trim();

  const unidadPedido =
    piezasCaja > 1 && uMayoreo ? uMayoreo : uCompra || uBase;

  return {
    factorEnvase,
    piezasCaja,
    factorTotal,
    uMayoreo,
    uCompra,
    uBase,
    unidadPedido,
  };
}

function obtenerCostoUnitarioRealProducto(prod) {
  if (!prod) return 0;
  const costo = Number(prod.costo_unitario || 0);
  const factor = Number(prod.factor_conversion || 1);
  return factor > 0 ? costo / factor : costo;
}

function calcularFechaVencimiento(condicion, fechaBaseIso = null) {
  const diasMapa = {
    CONTADO: 0,
    CREDITO_15: 15,
    CREDITO_30: 30,
    CREDITO_45: 45,
    CREDITO_60: 60,
  };
  const dias = diasMapa[condicion] ?? 0;
  const base = fechaBaseIso ? new Date(fechaBaseIso) : new Date();
  if (Number.isNaN(base.getTime())) return null;
  base.setDate(base.getDate() + dias);
  return base.toISOString().slice(0, 10);
}

function badgeEstadoPago(sol) {
  if (sol.estado === "CANCELADA") return "";
  const estadoPago = String(sol.estado_pago || "PENDIENTE").toUpperCase();
  if (estadoPago === "PAGADA") {
    return `<span class="inline-flex items-center text-[11px] font-bold px-2.5 py-0.5 rounded-full border bg-emerald-50 text-emerald-800 border-emerald-200">✓ Pagada</span>`;
  }
  const hoyIso = new Date().toISOString().slice(0, 10);
  const vencida =
    sol.fecha_vencimiento_pago && sol.fecha_vencimiento_pago < hoyIso;
  if (vencida) {
    return `<span class="inline-flex items-center text-[11px] font-bold px-2.5 py-0.5 rounded-full border bg-red-50 text-red-700 border-red-200">⚠ Vencida (${sol.fecha_vencimiento_pago})</span>`;
  }
  return `<span class="inline-flex items-center text-[11px] font-bold px-2.5 py-0.5 rounded-full border bg-amber-50 text-amber-800 border-amber-200">💳 Pend. Pago${sol.fecha_vencimiento_pago ? ` (${sol.fecha_vencimiento_pago})` : ""}</span>`;
}

async function obtenerMapaCatalogoPorCodigos(db, codigos) {
  const mapa = new Map();
  if (!db || !codigos || !codigos.length) return mapa;

  const unicos = Array.from(new Set(codigos.filter(Boolean)));
  const chunkSize = 200;

  for (let i = 0; i < unicos.length; i += chunkSize) {
    const lote = unicos.slice(i, i + chunkSize);
    const { data, error } = await db
      .from("productos_almacen")
      .select(
        "codigo_barras, nombre, unidad_medida, unidad_compra, factor_conversion, unidad_mayoreo, piezas_por_caja, costo_unitario, proveedor_default",
      )
      .in("codigo_barras", lote);

    if (!error && Array.isArray(data)) {
      data.forEach((p) => mapa.set(p.codigo_barras, p));
    }
  }
  return mapa;
}

function generarFolioSolicitud(ranchoId, prefijo = "SOL") {
  const pref = String(ranchoId || "RCH").slice(0, 3).toUpperCase();
  const stamp = new Date().toISOString().slice(2, 10).replace(/-/g, "");
  const rand = String(Math.floor(100 + Math.random() * 900));
  return `${prefijo}-${pref}-${stamp}-${rand}`;
}

async function generarFolioOrdenConsecutivo(db, baseInicial = 16629) {
  if (!db) return `OC-${baseInicial}`;

  const { data, error } = await db
    .from("solicitudes_compra")
    .select("folio_solicitud")
    .ilike("folio_solicitud", "OC-%")
    .order("id_solicitud", { ascending: false })
    .limit(50);

  if (error || !Array.isArray(data) || !data.length) {
    return `OC-${baseInicial}`;
  }

  let maxNum = baseInicial - 1;
  for (const row of data) {
    const match = String(row.folio_solicitud || "").match(/OC-(\d+)/i);
    if (match) {
      const n = Number(match[1]);
      if (Number.isFinite(n) && n > maxNum) {
        maxNum = n;
      }
    }
  }

  return `OC-${maxNum + 1}`;
}

function calcularTotalesOrdenDetalle(detalles) {
  let subtotal = 0;
  let descuentoTotal = 0;
  let ivaTotal = 0;

  for (const d of detalles) {
    const cant = Number(d.cantEnvase ?? d.cantidad_pedida ?? d.cantidad_solicitada ?? 0);
    const precio = Number(d.precioEnvase ?? d.costo_unitario ?? 0);
    const descPct = Math.max(0, Math.min(100, Number(d.descuento_pct || 0)));
    const ivaPct = Math.max(0, Number(d.iva_pct || 0));

    const importeBruto = cant * precio;
    const descMonto = importeBruto * (descPct / 100);
    const baseIva = importeBruto - descMonto;
    const ivaMonto = baseIva * (ivaPct / 100);

    subtotal += importeBruto;
    descuentoTotal += descMonto;
    ivaTotal += ivaMonto;
  }

  const total = subtotal - descuentoTotal + ivaTotal;
  return {
    subtotal: Number(subtotal.toFixed(2)),
    descuentoTotal: Number(descuentoTotal.toFixed(2)),
    ivaTotal: Number(ivaTotal.toFixed(2)),
    total: Number(total.toFixed(2)),
  };
}

// ============================================================================
// CONSOLIDACIÓN AUTOMÁTICA POR PROVEEDOR (EN ESTADO SOLICITADA)
// ============================================================================
async function autoSepararSolicitudesPorProveedor(db, ranchoId) {
  if (!db) return 0;
  const solicitudes = await obtenerSolicitudes(ranchoId, ["SOLICITADA"]);
  if (!solicitudes.length) return 0;

  const grupos = new Map(); // proveedor -> { solDestinoId, items[] }
  const sinProveedor = [];

  for (const sol of solicitudes) {
    const dets = sol.solicitudes_compra_detalle || [];
    for (const d of dets) {
      const prov = String(d.proveedor_sugerido || sol.proveedor || "")
        .trim()
        .toUpperCase();
      if (!prov || prov === "VARIOS") {
        sinProveedor.push({ sol, det: d });
      } else {
        if (!grupos.has(prov)) {
          grupos.set(prov, { solDestinoId: null, items: [] });
        }
        grupos.get(prov).items.push({ sol, det: d });
      }
    }
  }

  if (grupos.size === 0) return 0;

  let cambios = 0;
  const idsSolsUsadas = new Set();

  for (const [provNombre, grupo] of grupos.entries()) {
    const existente = solicitudes.find(
      (s) =>
        !idsSolsUsadas.has(s.id_solicitud) &&
        String(s.proveedor || "").trim().toUpperCase() === provNombre,
    );

    if (existente) {
      grupo.solDestinoId = existente.id_solicitud;
      idsSolsUsadas.add(existente.id_solicitud);
    } else {
      const base = grupo.items[0].sol;
      const nuevoFolio = generarFolioSolicitud(ranchoId, "SOL");
      const { data: nuevaSol, error: errNueva } = await db
        .from("solicitudes_compra")
        .insert({
          folio_solicitud: nuevoFolio,
          id_rancho: ranchoId,
          area: base.area || "FARMACIA",
          proveedor: provNombre,
          fecha_requerida: base.fecha_requerida || null,
          tipo_compra: base.tipo_compra || "NORMAL",
          observaciones: `Agrupada automáticamente por proveedor (${provNombre})`,
          solicitado_por: base.solicitado_por || "Farmacia",
          estado: "SOLICITADA",
        })
        .select("id_solicitud")
        .single();

      if (errNueva || !nuevaSol) continue;
      grupo.solDestinoId = nuevaSol.id_solicitud;
      idsSolsUsadas.add(nuevaSol.id_solicitud);
      cambios++;
    }

    const idsMover = grupo.items
      .filter((x) => x.sol.id_solicitud !== grupo.solDestinoId)
      .map((x) => x.det.id_detalle);

    if (idsMover.length > 0) {
      await db
        .from("solicitudes_compra_detalle")
        .update({
          id_solicitud: grupo.solDestinoId,
          proveedor_sugerido: provNombre,
        })
        .in("id_detalle", idsMover);
      cambios++;
    }
  }

  // Eliminar cualquier solicitud SOLICITADA que se haya quedado vacía (0 partidas)
  for (const sol of solicitudes) {
    if (idsSolsUsadas.has(sol.id_solicitud)) continue;
    const quedanSinProv = sinProveedor.some(
      (x) => x.sol.id_solicitud === sol.id_solicitud,
    );
    if (!quedanSinProv) {
      await db
        .from("solicitudes_compra")
        .delete()
        .eq("id_solicitud", sol.id_solicitud);
    }
  }

  return cambios;
}

// ============================================================================
// GENERADOR DE PDF / IMPRESIÓN ELEGANTE — ORDEN DE COMPRA MATANUZKA
// ============================================================================
export async function imprimirOrdenCompraPDF(sol) {
  const ranchoNombre = RANCH_NAMES[sol.id_rancho] || sol.id_rancho || "MATANUZKA";
  const provNombre =
    sol.proveedor || sol._proveedor_auto || "PROVEEDOR POR DEFINIR";
  const fechaEmision =
    sol.fecha_pedido || sol.creado_en
      ? new Date(sol.fecha_pedido || sol.creado_en).toLocaleDateString("es-MX", {
          day: "2-digit",
          month: "2-digit",
          year: "numeric",
        })
      : new Date().toLocaleDateString("es-MX");
  const fechaEntrega = sol.fecha_entrega || sol.fecha_requerida || fechaEmision;
  const formaPago = sol.forma_pago_sat || "99 POR DEFINIR";
  const metodoPago =
    sol.metodo_pago_sat || "PUE PAGO EN UNA SOLA EXHIBICIÓN";
  const moneda = sol.moneda || "MXN";
  const tipoCambio = Number(sol.tipo_cambio || 1).toFixed(1);
  const compro =
    sol.revisado_por ||
    state.currentUser?.nombre ||
    sol.solicitado_por ||
    "MONSERRATH RUVALCABA";

  const detalles = [...(sol.solicitudes_compra_detalle || [])].sort((a, b) =>
    String(a.nombre_producto || "").localeCompare(
      String(b.nombre_producto || ""),
      "es",
      { sensitivity: "base" },
    ),
  );

  let importeTotal = 0;
  let descuentoTotal = 0;
  let ivaTotal = 0;

  const filasHtml = detalles
    .map((d) => {
      const { factorTotal, unidadPedido } = obtenerInfoEmpaque(d);
      const cantBase = Number(d.cantidad_pedida || d.cantidad_solicitada || 0);
      const costUBase = Number(d.costo_unitario || 0);

      const cantMostrar =
        factorTotal > 1 ? Math.ceil(cantBase / factorTotal) : cantBase;
      const precioUnitMostrar =
        factorTotal > 1 ? costUBase * factorTotal : costUBase;

      const descPct = Number(d.descuento_pct || 0);
      const ivaPct = Number(d.iva_pct || 0);

      const importeBruto = cantMostrar * precioUnitMostrar;
      const descMonto = importeBruto * (descPct / 100);
      const baseIva = importeBruto - descMonto;
      const ivaMonto = baseIva * (ivaPct / 100);

      importeTotal += importeBruto;
      descuentoTotal += descMonto;
      ivaTotal += ivaMonto;

      const nota = [
        d.nota_linea || "",
        d.descripcion_secundaria ? `(${d.descripcion_secundaria})` : "",
      ]
        .filter(Boolean)
        .join(" ");

      return `
        <tr>
          <td style="font-family: Consolas, monospace; font-size: 8.5px; text-align: center; padding: 5px; border: 1px solid #cbd5e1;">${d.codigo_barras || "-"}</td>
          <td style="text-align: right; font-weight: 700; padding: 5px; border: 1px solid #cbd5e1; white-space: nowrap;">${cantMostrar.toFixed(1)}</td>
          <td style="text-align: center; padding: 5px; border: 1px solid #cbd5e1;">${String(unidadPedido || "UNIDAD").toUpperCase()}</td>
          <td style="padding: 5px; border: 1px solid #cbd5e1;">
            <div style="font-weight: 700; color: #0f172a;">${d.nombre_producto || ""}</div>
            ${nota ? `<div style="font-size: 8px; color: #475569; margin-top: 1px; font-style: italic;">${nota}</div>` : ""}
          </td>
          <td style="text-align: right; padding: 5px; border: 1px solid #cbd5e1;">${descPct.toFixed(1)}</td>
          <td style="text-align: right; padding: 5px; border: 1px solid #cbd5e1; white-space: nowrap;">${formatoMoneda(precioUnitMostrar)}</td>
          <td style="text-align: right; font-weight: 700; padding: 5px; border: 1px solid #cbd5e1; white-space: nowrap;">${formatoMoneda(importeBruto)}</td>
          <td style="text-align: right; padding: 5px; border: 1px solid #cbd5e1; white-space: nowrap;">${formatoMoneda(ivaMonto)}</td>
          <td style="text-align: center; padding: 5px; border: 1px solid #cbd5e1;">${moneda}</td>
          <td style="text-align: center; padding: 5px; border: 1px solid #cbd5e1;">${tipoCambio}</td>
        </tr>`;
    })
    .join("");

  const totalFinal = importeTotal - descuentoTotal + ivaTotal;
  const nombreArchivoPdf = `${sol.folio_solicitud || "ORDEN_COMPRA"}_${sol.id_rancho || "MATANUZKA"}.pdf`;

  const htmlContenido = `
    <div style="font-family: 'Segoe UI', Arial, Helvetica, sans-serif; color: #0f172a; font-size: 10px; background: #fff; padding: 4px;">
      <div style="background: linear-gradient(135deg, #064e3b 0%, #0f172a 100%); color: #fff; padding: 14px 18px; border-radius: 10px; display: flex; justify-content: space-between; align-items: center; margin-bottom: 12px;">
        <div style="display: flex; align-items: center; gap: 12px;">
          <img src="./img/logo-matanuzka.png" style="height: 44px; width: auto; background: #fff; border-radius: 6px; padding: 3px;" onerror="this.style.display='none'" alt="Matanuzka" />
          <div>
            <h1 style="font-size: 20px; font-weight: 800; letter-spacing: 0.5px; margin: 0;">MATANUZKA</h1>
            <p style="font-size: 10px; color: #a7f3d0; margin: 2px 0 0;">Orden de Compra Oficial • [${ranchoNombre}]</p>
          </div>
        </div>
        <div style="text-align: right;">
          <div style="font-size: 9px; text-transform: uppercase; color: #cbd5e1;">Orden de Compra</div>
          <div style="font-size: 15px; font-weight: 800; color: #fff; margin-top: 2px;">${sol.folio_solicitud}</div>
          <div style="font-size: 9.5px; color: #e2e8f0; margin-top: 2px;">Emisión: ${fechaEmision}  |  Entrega: ${fechaEntrega}</div>
        </div>
      </div>

      <div style="display: grid; grid-template-columns: 1.35fr 1fr; gap: 10px; margin-bottom: 12px;">
        <div style="border: 1px solid #cbd5e1; border-radius: 8px; padding: 9px 11px; background: #f8fafc;">
          <div style="font-size: 9px; font-weight: 800; text-transform: uppercase; color: #065f46; border-bottom: 1px solid #cbd5e1; padding-bottom: 3px; margin-bottom: 5px;">Datos del Proveedor</div>
          <div style="margin-bottom: 2px;"><b>Proveedor:</b> ${provNombre}</div>
          <div style="margin-bottom: 2px;"><b>RFC:</b> ${sol.proveedor_rfc || ""}</div>
          <div style="margin-bottom: 2px;"><b>Domicilio:</b> ${sol.proveedor_domicilio || ""}</div>
          <div style="margin-bottom: 2px;"><b>Teléfono:</b> ${sol.proveedor_telefono || ""}</div>
          <div style="margin-bottom: 2px;"><b>Email:</b> ${sol.proveedor_email || ""}</div>
          <div style="margin-bottom: 2px;"><b>Contacto:</b> ${sol.proveedor_contacto || ""}</div>
          <div style="margin-bottom: 2px;"><b>Forma Pago:</b> ${formaPago} METODO DE PAGO: ${metodoPago}</div>
          <div style="margin-bottom: 2px;"><b>Condiciones de Pago:</b> ${String(sol.condicion_pago || "").replace("_", " ")}</div>
          <div style="margin-bottom: 2px;"><b>Fecha Entrega:</b> ${fechaEntrega}</div>
          <div><b>Observaciones Generales:</b> ${sol.observaciones || ""}</div>
        </div>

        <div style="border: 1px solid #cbd5e1; border-radius: 8px; padding: 9px 11px; background: #f8fafc;">
          <div style="font-size: 9px; font-weight: 800; text-transform: uppercase; color: #065f46; border-bottom: 1px solid #cbd5e1; padding-bottom: 3px; margin-bottom: 5px;">Datos de la Empresa</div>
          <div style="margin-bottom: 2px;"><b>Empresa:</b> MATANUZKA</div>
          <div style="margin-bottom: 2px;"><b>RFC:</b> MATANUZKA</div>
          <div style="margin-bottom: 2px;"><b>Domicilio:</b> ZAC 1 ZAC, ZAC, ZAC, México, C.P. 12345</div>
          <div style="margin-bottom: 2px;"><b>Tel.:</b> ${sol.empresa_telefono || ""}</div>
          <div style="margin-bottom: 2px;"><b>Compró:</b> ${compro}</div>
          <div><b>Factura / Ref.:</b> ${sol.folio_factura || "Pendiente"}</div>
        </div>
      </div>

      <div style="font-size: 11px; font-weight: 800; color: #0f172a; margin: 8px 0 5px; display: flex; justify-content: space-between; border-top: 1.5px solid #0f172a; padding-top: 5px;">
        <span>Detalles Compra</span>
        <span style="font-size: 9.5px; font-weight: 600; color: #475569;">Compró: <b>${compro}</b></span>
      </div>

      <table style="width: 100%; border-collapse: collapse; margin-bottom: 10px; font-size: 9px;">
        <thead>
          <tr>
            <th style="background: #0f172a; color: #fff; font-size: 8px; text-transform: uppercase; padding: 5px 4px; border: 1px solid #0f172a;">Cod. Prod.</th>
            <th style="background: #0f172a; color: #fff; font-size: 8px; text-transform: uppercase; padding: 5px 4px; border: 1px solid #0f172a;">Cant.</th>
            <th style="background: #0f172a; color: #fff; font-size: 8px; text-transform: uppercase; padding: 5px 4px; border: 1px solid #0f172a;">Unidad</th>
            <th style="background: #0f172a; color: #fff; font-size: 8px; text-transform: uppercase; padding: 5px 4px; border: 1px solid #0f172a;">Descripción Producto</th>
            <th style="background: #0f172a; color: #fff; font-size: 8px; text-transform: uppercase; padding: 5px 4px; border: 1px solid #0f172a;">Desc. %</th>
            <th style="background: #0f172a; color: #fff; font-size: 8px; text-transform: uppercase; padding: 5px 4px; border: 1px solid #0f172a;">Precio Unit.</th>
            <th style="background: #0f172a; color: #fff; font-size: 8px; text-transform: uppercase; padding: 5px 4px; border: 1px solid #0f172a;">Importe</th>
            <th style="background: #0f172a; color: #fff; font-size: 8px; text-transform: uppercase; padding: 5px 4px; border: 1px solid #0f172a;">IVA</th>
            <th style="background: #0f172a; color: #fff; font-size: 8px; text-transform: uppercase; padding: 5px 4px; border: 1px solid #0f172a;">Mon.</th>
            <th style="background: #0f172a; color: #fff; font-size: 8px; text-transform: uppercase; padding: 5px 4px; border: 1px solid #0f172a;">T.C.</th>
          </tr>
        </thead>
        <tbody>${filasHtml}</tbody>
      </table>

      <div style="display: grid; grid-template-columns: 1.4fr 1fr; gap: 12px; align-items: start; margin-top: 6px;">
        <div style="border: 1px solid #cbd5e1; border-radius: 8px; padding: 8px 10px; min-height: 70px; font-size: 9px; color: #334155;">
          <div style="font-size: 8.5px; font-weight: 800; text-transform: uppercase; color: #065f46; border-bottom: 1px solid #cbd5e1; padding-bottom: 3px; margin-bottom: 4px;">Observaciones Generales</div>
          <div>${sol.observaciones || "Sin observaciones adicionales."}</div>
        </div>

        <div style="border: 1px solid #065f46; border-radius: 8px; overflow: hidden;">
          <div style="display: flex; justify-content: space-between; padding: 5px 9px; border-bottom: 1px solid #e2e8f0; font-size: 9.5px;"><span>Importe Total:</span><b>${formatoMoneda(importeTotal)}</b></div>
          <div style="display: flex; justify-content: space-between; padding: 5px 9px; border-bottom: 1px solid #e2e8f0; font-size: 9.5px;"><span>Descuento:</span><span>${formatoMoneda(descuentoTotal)}</span></div>
          <div style="display: flex; justify-content: space-between; padding: 5px 9px; border-bottom: 1px solid #e2e8f0; font-size: 9.5px;"><span>IVA:</span><span>${formatoMoneda(ivaTotal)}</span></div>
          <div style="display: flex; justify-content: space-between; padding: 7px 9px; background: #064e3b; color: #fff; font-size: 11.5px; font-weight: 800;"><span>Total Compra (${moneda}):</span><span>${formatoMoneda(totalFinal)}</span></div>
        </div>
      </div>

      <div style="display: grid; grid-template-columns: 1fr 1fr 1fr; gap: 20px; margin-top: 34px; text-align: center;">
        <div style="border-top: 1px solid #334155; padding-top: 4px; font-size: 8.5px; font-weight: 700; color: #475569;">Elaboró / Compras<br>${compro}</div>
        <div style="border-top: 1px solid #334155; padding-top: 4px; font-size: 8.5px; font-weight: 700; color: #475569;">Autorizó<br>Gerencia / Administración</div>
        <div style="border-top: 1px solid #334155; padding-top: 4px; font-size: 8.5px; font-weight: 700; color: #475569;">Recibió Conforme<br>Almacén ${ranchoNombre}</div>
      </div>
    </div>
  `;

  if (typeof window.html2pdf === "function") {
    const temp = document.createElement("div");
    temp.innerHTML = htmlContenido;
    temp.style.width = "195mm";
    document.body.appendChild(temp);

    try {
      await window
        .html2pdf()
        .set({
          margin: [8, 8, 8, 8],
          filename: nombreArchivoPdf,
          image: { type: "jpeg", quality: 0.98 },
          html2canvas: { scale: 2, useCORS: true, logging: false },
          jsPDF: { unit: "mm", format: "letter", orientation: "portrait" },
        })
        .from(temp)
        .save();
    } finally {
      temp.remove();
    }
    return;
  }

  const win = window.open("", "_blank", "width=980,height=780");
  if (!win) {
    mostrarToast(
      "Permite las ventanas emergentes para imprimir o guardar el PDF.",
      "warning",
    );
    return;
  }
  win.document.write(
    `<!doctype html><html lang="es"><head><meta charset="UTF-8"><title>${nombreArchivoPdf}</title></head><body>${htmlContenido}<script>window.onload=()=>setTimeout(()=>window.print(),220);<\/script></body></html>`,
  );
  win.document.close();
}

// ============================================================================
// MODAL: CREAR O EDITAR ORDEN DE COMPRA COMPLETA (MANUAL O EXISTENTE)
// ============================================================================
function abrirModalOrdenCompraEditor({
  sol = null,
  proveedoresList = [],
  onSaved = () => {},
}) {
  const existente = document.getElementById("modal-editor-orden-compra");
  if (existente) existente.remove();

  const esNueva = !sol;
  const ranchoId = sol?.id_rancho || state.activeRanchId;
  const area = sol?.area || (state.activeAreaFilter !== "TODAS" ? state.activeAreaFilter : "FARMACIA");

  const lineas = esNueva
    ? []
    : (sol.solicitudes_compra_detalle || []).map((d) => {
        const { factorTotal, unidadPedido } = obtenerInfoEmpaque(d);
        const cantBase = Number(d.cantidad_pedida || d.cantidad_solicitada || 0);
        const costUBase = Number(d.costo_unitario || 0);
        return {
          id_detalle: d.id_detalle,
          codigo_barras: d.codigo_barras || "",
          nombre_producto: d.nombre_producto || "",
          nota_linea: d.nota_linea || "",
          unidad_medida: d.unidad_medida || "Pieza",
          unidadPedido: unidadPedido || d.unidad_medida || "UNIDAD",
          factorTotal: factorTotal > 0 ? factorTotal : 1,
          cantEnvase: factorTotal > 1 ? Math.ceil(cantBase / factorTotal) : cantBase,
          precioEnvase: factorTotal > 1 ? Number((costUBase * factorTotal).toFixed(2)) : Number(costUBase.toFixed(2)),
          descuento_pct: Number(d.descuento_pct || 0),
          iva_pct: Number(d.iva_pct || 0),
          esNuevaLinea: false,
        };
      });

  const datalistProvs = proveedoresList
    .map((pv) => `<option value="${pv.replace(/"/g, "")}"></option>`)
    .join("");

  const overlay = document.createElement("div");
  overlay.id = "modal-editor-orden-compra";
  overlay.className =
    "fixed inset-0 z-50 bg-slate-900/65 backdrop-blur-[1px] flex items-center justify-center p-3 sm:p-5";

  overlay.innerHTML = `
    <datalist id="datalist-provs-modal-oc">${datalistProvs}</datalist>
    <div class="bg-slate-50 w-full max-w-5xl max-h-[92vh] rounded-3xl shadow-2xl border border-slate-200 flex flex-col overflow-hidden">
      <div class="px-5 py-4 bg-gradient-to-r from-emerald-900 to-slate-900 text-white flex items-center justify-between gap-3">
        <div>
          <h3 class="font-extrabold text-base">
            ${esNueva ? "➕ Nueva Orden de Compra Manual" : `✏️ Editar Orden de Compra — ${sol.folio_solicitud}`}
          </h3>
          <p class="text-xs text-emerald-200">
            ${RANCH_NAMES[ranchoId] || ranchoId} • Ajusta proveedor, IVA (0% / 16%), descuentos, notas e imprime en PDF.
          </p>
        </div>
        <button type="button" id="oc-btn-cerrar" class="text-slate-300 hover:text-white font-bold text-xl px-2 cursor-pointer">✕</button>
      </div>

      <div class="p-5 overflow-y-auto space-y-4 flex-1">
        <div class="grid grid-cols-1 md:grid-cols-3 gap-3 bg-white p-4 rounded-2xl border border-slate-200">
          <div>
            <label class="block text-[10px] font-bold text-slate-500 uppercase mb-1">Proveedor *</label>
            <input id="oc-prov" type="text" list="datalist-provs-modal-oc" value="${sol?.proveedor || sol?._proveedor_auto || ""}"
              placeholder="Razón social del proveedor"
              class="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs font-bold" />
          </div>
          <div>
            <label class="block text-[10px] font-bold text-slate-500 uppercase mb-1">RFC Proveedor</label>
            <input id="oc-rfc" type="text" value="${sol?.proveedor_rfc || ""}" placeholder="RFC"
              class="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs font-mono" />
          </div>
          <div>
            <label class="block text-[10px] font-bold text-slate-500 uppercase mb-1">Teléfono</label>
            <input id="oc-tel" type="text" value="${sol?.proveedor_telefono || ""}" placeholder="Ej. 4499734572"
              class="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs" />
          </div>
          <div>
            <label class="block text-[10px] font-bold text-slate-500 uppercase mb-1">Email Proveedor</label>
            <input id="oc-email" type="email" value="${sol?.proveedor_email || ""}" placeholder="correo@proveedor.com"
              class="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs" />
          </div>
          <div>
            <label class="block text-[10px] font-bold text-slate-500 uppercase mb-1">Contacto Proveedor</label>
            <input id="oc-contacto" type="text" value="${sol?.proveedor_contacto || ""}" placeholder="Nombre del contacto"
              class="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs" />
          </div>
          <div>
            <label class="block text-[10px] font-bold text-slate-500 uppercase mb-1">Fecha Entrega</label>
            <input id="oc-entrega" type="date" value="${sol?.fecha_entrega || sol?.fecha_requerida || new Date().toISOString().slice(0, 10)}"
              class="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs" />
          </div>
          <div class="md:col-span-3">
            <label class="block text-[10px] font-bold text-slate-500 uppercase mb-1">Domicilio Proveedor</label>
            <input id="oc-dom" type="text" value="${sol?.proveedor_domicilio || ""}" placeholder="Calle, Colonia, Ciudad, C.P."
              class="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs" />
          </div>
          <div>
            <label class="block text-[10px] font-bold text-slate-500 uppercase mb-1">Forma Pago (SAT)</label>
            <input id="oc-forma-sat" type="text" value="${sol?.forma_pago_sat || "99 POR DEFINIR"}"
              class="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs" />
          </div>
          <div>
            <label class="block text-[10px] font-bold text-slate-500 uppercase mb-1">Método Pago (SAT)</label>
            <input id="oc-metodo-sat" type="text" value="${sol?.metodo_pago_sat || "PUE PAGO EN UNA SOLA EXHIBICIÓN"}"
              class="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs" />
          </div>
          <div>
            <label class="block text-[10px] font-bold text-slate-500 uppercase mb-1">Condición de Pago</label>
            <select id="oc-condicion" class="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs bg-white">
              <option value="CONTADO" ${(sol?.condicion_pago || "CONTADO") === "CONTADO" ? "selected" : ""}>Contado</option>
              <option value="CREDITO_15" ${sol?.condicion_pago === "CREDITO_15" ? "selected" : ""}>Crédito 15 días</option>
              <option value="CREDITO_30" ${sol?.condicion_pago === "CREDITO_30" ? "selected" : ""}>Crédito 30 días</option>
              <option value="CREDITO_45" ${sol?.condicion_pago === "CREDITO_45" ? "selected" : ""}>Crédito 45 días</option>
              <option value="CREDITO_60" ${sol?.condicion_pago === "CREDITO_60" ? "selected" : ""}>Crédito 60 días</option>
            </select>
          </div>
          <div class="md:col-span-3">
            <label class="block text-[10px] font-bold text-slate-500 uppercase mb-1">Observaciones Generales</label>
            <input id="oc-obs" type="text" value="${sol?.observaciones || ""}" placeholder="Notas generales de la orden..."
              class="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs" />
          </div>
        </div>

        <div class="bg-white p-4 rounded-2xl border border-slate-200 space-y-3">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <h4 class="font-extrabold text-sm text-slate-800">Partidas (Detalles Compra)</h4>
            <button type="button" id="oc-btn-add-linea"
              class="bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold px-3 py-1.5 rounded-xl cursor-pointer">
              + Agregar Partida
            </button>
          </div>
          <div id="oc-lineas-container" class="space-y-2"></div>
        </div>
      </div>

      <div class="px-5 py-4 bg-white border-t border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div id="oc-totales-resumen" class="text-xs text-slate-700 flex flex-wrap gap-4 tabular-nums"></div>
        <div class="flex flex-wrap items-center gap-2">
          <button type="button" id="oc-btn-cancelar"
            class="text-xs font-bold text-slate-600 hover:bg-slate-100 px-4 py-2.5 rounded-xl border border-slate-200 cursor-pointer">
            Cancelar
          </button>
          <button type="button" id="oc-btn-guardar"
            class="text-xs font-extrabold bg-slate-900 hover:bg-emerald-700 text-white px-5 py-2.5 rounded-xl cursor-pointer">
            💾 Guardar Orden
          </button>
          <button type="button" id="oc-btn-guardar-pdf"
            class="text-xs font-extrabold bg-emerald-600 hover:bg-emerald-700 text-white px-5 py-2.5 rounded-xl cursor-pointer">
            📄 Guardar y Ver PDF
          </button>
        </div>
      </div>
    </div>
  `;

  document.body.appendChild(overlay);

  const pintarLineas = () => {
    const box = overlay.querySelector("#oc-lineas-container");
    if (!lineas.length) {
      box.innerHTML = `<div class="text-center text-xs text-slate-400 py-6 border border-dashed border-slate-200 rounded-xl">Agrega al menos una partida con el botón "+ Agregar Partida".</div>`;
    } else {
      box.innerHTML = lineas
        .map(
          (l, idx) => `
          <div class="grid grid-cols-12 gap-2 items-center bg-slate-50 p-2.5 rounded-xl border border-slate-200 text-xs">
            <div class="col-span-12 sm:col-span-4 space-y-1">
              <div class="flex gap-1 relative">
                <input type="text" data-oc-idx="${idx}" data-oc-k="codigo_barras" value="${l.codigo_barras}" placeholder="Código"
                  class="inp-oc-line w-28 rounded-lg border border-slate-300 bg-white px-2 py-1 text-[11px] font-mono" />
                <div class="flex-1 relative">
                  <input type="text" data-oc-idx="${idx}" data-oc-k="nombre_producto" data-oc-search="${idx}" value="${l.nombre_producto}"
                    placeholder="Buscar descripción del producto..." autocomplete="off"
                    class="inp-oc-line inp-oc-search w-full rounded-lg border border-slate-300 bg-white px-2 py-1 text-[11px] font-bold" />
                  <div id="oc-sug-${idx}" class="hidden absolute left-0 right-0 top-full mt-1 z-50 bg-white border border-slate-300 rounded-xl shadow-xl max-h-52 overflow-y-auto"></div>
                </div>
              </div>
              <input type="text" data-oc-idx="${idx}" data-oc-k="nota_linea" value="${l.nota_linea || ""}" placeholder="Nota opcional (ej. 10 FRASCOS DE 10DS)"
                class="inp-oc-line w-full rounded-lg border border-slate-200 bg-white px-2 py-1 text-[10px] italic text-slate-600" />
            </div>
            <div class="col-span-3 sm:col-span-1">
              <label class="block text-[9px] text-slate-500">Cant.</label>
              <input type="number" step="0.01" min="0.01" data-oc-idx="${idx}" data-oc-k="cantEnvase" value="${l.cantEnvase}"
                class="inp-oc-line w-full text-center font-bold rounded-lg border border-slate-300 bg-white px-1.5 py-1 text-[11px]" />
            </div>
            <div class="col-span-3 sm:col-span-2">
              <label class="block text-[9px] text-slate-500">Unidad</label>
              <input type="text" data-oc-idx="${idx}" data-oc-k="unidadPedido" value="${l.unidadPedido}"
                class="inp-oc-line w-full text-center rounded-lg border border-slate-300 bg-white px-1.5 py-1 text-[11px]" />
            </div>
            <div class="col-span-3 sm:col-span-2">
              <label class="block text-[9px] text-slate-500">Precio Unit.</label>
              <input type="number" step="0.01" min="0" data-oc-idx="${idx}" data-oc-k="precioEnvase" value="${l.precioEnvase}"
                class="inp-oc-line w-full text-right font-bold rounded-lg border border-slate-300 bg-white px-1.5 py-1 text-[11px]" />
            </div>
            <div class="col-span-2 sm:col-span-1">
              <label class="block text-[9px] text-slate-500">Desc.%</label>
              <input type="number" step="0.1" min="0" max="100" data-oc-idx="${idx}" data-oc-k="descuento_pct" value="${l.descuento_pct}"
                class="inp-oc-line w-full text-center rounded-lg border border-slate-300 bg-white px-1 py-1 text-[11px]" />
            </div>
            <div class="col-span-2 sm:col-span-1">
              <label class="block text-[9px] text-slate-500">IVA</label>
              <select data-oc-idx="${idx}" data-oc-k="iva_pct"
                class="inp-oc-line w-full rounded-lg border border-slate-300 bg-white px-1 py-1 text-[11px]">
                <option value="0" ${Number(l.iva_pct) === 0 ? "selected" : ""}>0%</option>
                <option value="16" ${Number(l.iva_pct) === 16 ? "selected" : ""}>16%</option>
              </select>
            </div>
            <div class="col-span-1 sm:col-span-1 text-right pt-3">
              <button type="button" data-oc-del="${idx}" class="btn-oc-del text-rose-500 hover:text-rose-700 font-bold text-sm cursor-pointer">🗑️</button>
            </div>
          </div>`,
        )
        .join("");
    }

    const actualizarTotalesUI = () => {
      const tots = calcularTotalesOrdenDetalle(lineas);
      overlay.querySelector("#oc-totales-resumen").innerHTML = `
        <span>Importe: <b>${formatoMoneda(tots.subtotal)}</b></span>
        <span>Desc.: <b>${formatoMoneda(tots.descuentoTotal)}</b></span>
        <span>IVA: <b>${formatoMoneda(tots.ivaTotal)}</b></span>
        <span class="text-sm text-emerald-800">Total: <b>${formatoMoneda(tots.total)} MXN</b></span>
      `;
    };

    box.querySelectorAll(".inp-oc-line").forEach((el) => {
      el.addEventListener("input", () => {
        const i = Number(el.dataset.ocIdx);
        const k = el.dataset.ocK;
        if (!lineas[i]) return;
        lineas[i][k] =
          k === "cantEnvase" || k === "precioEnvase" || k === "descuento_pct" || k === "iva_pct"
            ? Number(el.value || 0)
            : el.value;
        actualizarTotalesUI();
      });
      el.addEventListener("change", () => {
        const i = Number(el.dataset.ocIdx);
        const k = el.dataset.ocK;
        if (k === "codigo_barras" && el.value.trim()) {
          buscarProductoPorCodigo(el.value.trim(), ranchoId, "TODAS").then((p) => {
            if (p && lineas[i]) {
              lineas[i].nombre_producto = p.nombre;
              lineas[i].precioEnvase = Number(p.costo_unitario || 0);
              lineas[i].factorTotal = Number(p.factor_conversion || 1) || 1;
              lineas[i].unidadPedido = p.unidad_compra || p.unidad_medida || "UNIDAD";
              pintarLineas();
            }
          });
        }
      });
    });

    // Buscador en vivo de productos por nombre o código en cada partida
    box.querySelectorAll(".inp-oc-search").forEach((inpSearch) => {
      let timerBusq = null;
      inpSearch.addEventListener("input", () => {
        const i = Number(inpSearch.dataset.ocSearch);
        const sugBox = box.querySelector(`#oc-sug-${i}`);
        if (!sugBox) return;

        const q = inpSearch.value.trim();
        clearTimeout(timerBusq);

        if (q.length < 2) {
          sugBox.classList.add("hidden");
          sugBox.innerHTML = "";
          return;
        }

        timerBusq = setTimeout(async () => {
          const matches = await buscarProductosPorNombre(q, "TODAS");
          if (!matches || !matches.length) {
            sugBox.innerHTML = `<div class="px-3 py-2 text-[11px] text-slate-400">Sin coincidencias en catálogo</div>`;
            sugBox.classList.remove("hidden");
            return;
          }

          sugBox.innerHTML = matches
            .slice(0, 12)
            .map(
              (m) => `
                <button type="button" data-pick-code="${m.codigo_barras}"
                  class="w-full text-left px-3 py-2 hover:bg-emerald-50 border-b border-slate-100 last:border-0 cursor-pointer">
                  <div class="font-bold text-[11px] text-slate-800">${m.nombre}</div>
                  <div class="text-[10px] text-slate-500 font-mono">${m.codigo_barras} • ${m.unidad_medida || "UNIDAD"} • ${formatoMoneda(Number(m.costo_unitario || 0))}</div>
                </button>`,
            )
            .join("");
          sugBox.classList.remove("hidden");

          sugBox.querySelectorAll("[data-pick-code]").forEach((btnPick) => {
            btnPick.addEventListener("click", async () => {
              const prod = await buscarProductoPorCodigo(
                btnPick.dataset.pickCode,
                ranchoId,
                "TODAS",
              );
              if (prod && lineas[i]) {
                lineas[i].codigo_barras = prod.codigo_barras;
                lineas[i].nombre_producto = prod.nombre;
                lineas[i].unidad_medida = prod.unidad_medida || "Pieza";
                lineas[i].unidadPedido =
                  prod.unidad_compra || prod.unidad_medida || "UNIDAD";
                lineas[i].factorTotal =
                  Number(prod.factor_conversion || 1) > 0
                    ? Number(prod.factor_conversion)
                    : 1;
                lineas[i].precioEnvase = Number(prod.costo_unitario || 0);
                pintarLineas();
              }
            });
          });
        }, 220);
      });

      inpSearch.addEventListener("blur", () => {
        const i = Number(inpSearch.dataset.ocSearch);
        setTimeout(() => {
          box.querySelector(`#oc-sug-${i}`)?.classList.add("hidden");
        }, 180);
      });
    });

    box.querySelectorAll(".btn-oc-del").forEach((btn) => {
      btn.addEventListener("click", () => {
        lineas.splice(Number(btn.dataset.ocDel), 1);
        pintarLineas();
      });
    });

    actualizarTotalesUI();
  };

  pintarLineas();

  overlay.querySelector("#oc-btn-add-linea").onclick = () => {
    lineas.push({
      id_detalle: null,
      codigo_barras: `MAN-${Date.now().toString().slice(-4)}`,
      nombre_producto: "",
      nota_linea: "",
      unidad_medida: "Pieza",
      unidadPedido: "UNIDAD",
      factorTotal: 1,
      cantEnvase: 1,
      precioEnvase: 0,
      descuento_pct: 0,
      iva_pct: 0,
      esNuevaLinea: true,
    });
    pintarLineas();
  };

  const cerrar = () => overlay.remove();
  overlay.querySelector("#oc-btn-cerrar").onclick = cerrar;
  overlay.querySelector("#oc-btn-cancelar").onclick = cerrar;

  const guardarOrden = async (abrirPdfDespues = false) => {
    const db = getDb();
    if (!db) return;

    const proveedor = overlay.querySelector("#oc-prov").value.trim();
    if (!proveedor) {
      mostrarToast("Ingresa el nombre del proveedor.", "warning");
      return;
    }
    const lineasValidas = lineas.filter((l) => l.nombre_producto.trim() && Number(l.cantEnvase) > 0);
    if (!lineasValidas.length) {
      mostrarToast("Agrega al menos una partida válida.", "warning");
      return;
    }

    const tots = calcularTotalesOrdenDetalle(lineasValidas);
    const condicionPago = overlay.querySelector("#oc-condicion").value;
    const payloadSol = {
      proveedor,
      proveedor_rfc: overlay.querySelector("#oc-rfc").value.trim() || null,
      proveedor_domicilio: overlay.querySelector("#oc-dom").value.trim() || null,
      proveedor_telefono: overlay.querySelector("#oc-tel").value.trim() || null,
      proveedor_email: overlay.querySelector("#oc-email").value.trim() || null,
      proveedor_contacto: overlay.querySelector("#oc-contacto").value.trim() || null,
      fecha_entrega: overlay.querySelector("#oc-entrega").value || null,
      forma_pago_sat: overlay.querySelector("#oc-forma-sat").value.trim() || "99 POR DEFINIR",
      metodo_pago_sat: overlay.querySelector("#oc-metodo-sat").value.trim() || "PUE PAGO EN UNA SOLA EXHIBICIÓN",
      condicion_pago: condicionPago,
      fecha_vencimiento_pago: calcularFechaVencimiento(condicionPago),
      observaciones: overlay.querySelector("#oc-obs").value.trim() || null,
      descuento_total: tots.descuentoTotal,
      iva_total: tots.ivaTotal,
      total_orden: tots.total,
      revisado_por: state.currentUser?.nombre || state.currentUser?.id_usuario || "Compras",
    };

    try {
      let idSolFinal = sol?.id_solicitud;
      let folioFinal = sol?.folio_solicitud;

      if (esNueva) {
        folioFinal = await generarFolioOrdenConsecutivo(db, 16629);
        const { data: nuevaSol, error: errIns } = await db
          .from("solicitudes_compra")
          .insert({
            ...payloadSol,
            folio_solicitud: folioFinal,
            id_rancho: ranchoId,
            area,
            solicitado_por: state.currentUser?.nombre || state.currentUser?.id_usuario || "Compras",
            estado: "EN_PEDIDO",
            tipo_compra: "NORMAL",
            fecha_pedido: new Date().toISOString(),
          })
          .select("id_solicitud, folio_solicitud")
          .single();

        if (errIns) throw errIns;
        idSolFinal = nuevaSol.id_solicitud;
      } else {
        const { error: errUpd } = await db
          .from("solicitudes_compra")
          .update(payloadSol)
          .eq("id_solicitud", idSolFinal);
        if (errUpd) throw errUpd;
      }

      for (const l of lineasValidas) {
        const factor = Number(l.factorTotal || 1) > 0 ? Number(l.factorTotal) : 1;
        const detPayload = {
          codigo_barras: l.codigo_barras || `MAN-${Date.now().toString().slice(-4)}`,
          nombre_producto: l.nombre_producto.trim(),
          unidad_medida: l.unidad_medida || l.unidadPedido || "Pieza",
          cantidad_solicitada: Number((Number(l.cantEnvase) * factor).toFixed(3)),
          cantidad_pedida: Number((Number(l.cantEnvase) * factor).toFixed(3)),
          costo_unitario: Number((Number(l.precioEnvase) / factor).toFixed(4)),
          descuento_pct: Number(l.descuento_pct || 0),
          iva_pct: Number(l.iva_pct || 0),
          nota_linea: l.nota_linea?.trim() || null,
          proveedor_sugerido: proveedor,
        };

        if (l.id_detalle && !l.esNuevaLinea) {
          await db
            .from("solicitudes_compra_detalle")
            .update(detPayload)
            .eq("id_detalle", l.id_detalle);
        } else {
          await db.from("solicitudes_compra_detalle").insert({
            ...detPayload,
            id_solicitud: idSolFinal,
            cantidad_recibida: 0,
          });
        }
      }

      mostrarToast(`✅ Orden ${folioFinal} guardada.`, "success");

      if (abrirPdfDespues) {
        const objParaPdf = {
          ...(sol || {}),
          ...payloadSol,
          id_solicitud: idSolFinal,
          folio_solicitud: folioFinal,
          id_rancho: ranchoId,
          area,
          solicitudes_compra_detalle: lineasValidas.map((l) => ({
            ...l,
            cantidad_pedida: Number(l.cantEnvase) * Number(l.factorTotal || 1),
            costo_unitario: Number(l.precioEnvase) / Number(l.factorTotal || 1),
            _factor_conversion: Number(l.factorTotal || 1),
            _piezas_por_caja: 1,
            _unidad_compra: l.unidadPedido,
          })),
        };
        imprimirOrdenCompraPDF(objParaPdf);
      }

      cerrar();
      onSaved();
    } catch (err) {
      mostrarToast("Error guardando orden: " + err.message, "error");
    }
  };

  overlay.querySelector("#oc-btn-guardar").onclick = () => guardarOrden(false);
  overlay.querySelector("#oc-btn-guardar-pdf").onclick = () => guardarOrden(true);
}

export async function crearSolicitudDesdeFaltantes(
  ranchoId = state.activeRanchId,
  areaFilter = state.activeAreaFilter,
  itemsSeleccionados = null,
) {
  const db = getDb();
  if (!db) return null;

  let listaBase = itemsSeleccionados;
  if (!Array.isArray(listaBase)) {
    const res = await obtenerAlertasRancho(ranchoId, areaFilter);
    listaBase = res.bajoStock || [];
  }

  if (!listaBase.length) {
    mostrarToast("No hay productos seleccionados para solicitar.", "warning");
    return null;
  }

  const listaOrdenada = [...listaBase].sort((a, b) =>
    String(a.nombre || "")
      .trim()
      .localeCompare(String(b.nombre || "").trim(), "es", {
        sensitivity: "base",
      }),
  );

  const areaFinal =
    areaFilter && areaFilter !== "TODAS"
      ? areaFilter
      : listaOrdenada[0].area || "FARMACIA";

  const provsUnicos = Array.from(
    new Set(
      listaOrdenada
        .map((p) => String(p.proveedor_default || "").trim())
        .filter(Boolean),
    ),
  );

  const folio = generarFolioSolicitud(ranchoId);
  const { data: sol, error: errSol } = await db
    .from("solicitudes_compra")
    .insert({
      folio_solicitud: folio,
      id_rancho: ranchoId,
      area: areaFinal,
      proveedor: provsUnicos.length === 1 ? provsUnicos[0] : null,
      solicitado_por:
        state.currentUser?.nombre || state.currentUser?.id_usuario || "Usuario",
      estado: "SOLICITADA",
      tipo_compra: "NORMAL",
      observaciones: "Generada desde alertas de bajo stock",
    })
    .select("id_solicitud, folio_solicitud")
    .single();

  if (errSol) {
    mostrarToast("Error creando solicitud: " + errSol.message, "error");
    return null;
  }

  const partidas = listaOrdenada.map((p) => {
    const pedir =
      Number(p.cantidad_pedir || 0) > 0
        ? Number(p.cantidad_pedir)
        : Math.max(
            1,
            Number(
              (Number(p.stock_minimo || 1) - Number(p.stock_total || 0)).toFixed(3),
            ),
          );
    const costoRealUnit = obtenerCostoUnitarioRealProducto(p);
    return {
      id_solicitud: sol.id_solicitud,
      codigo_barras: p.codigo_barras,
      nombre_producto: p.nombre,
      unidad_medida: p.unidad_medida || "Pieza",
      cantidad_solicitada: pedir,
      cantidad_pedida: pedir,
      cantidad_recibida: 0,
      costo_unitario: Number(costoRealUnit.toFixed(4)),
      proveedor_sugerido: p.proveedor_default || null,
    };
  });

  const { error: errDet } = await db
    .from("solicitudes_compra_detalle")
    .insert(partidas);

  if (errDet) {
    mostrarToast("Error guardando partidas: " + errDet.message, "error");
    return null;
  }

  mostrarToast(
    `✅ Requisición ${sol.folio_solicitud} creada con ${partidas.length} producto(s).`,
    "success",
  );
  return sol;
}

async function obtenerSolicitudes(ranchoId, estados = null) {
  const db = getDb();
  if (!db) return [];

  let q = db
    .from("solicitudes_compra")
    .select(`
      *,
      solicitudes_compra_detalle (*)
    `)
    .eq("id_rancho", ranchoId)
    .order("creado_en", { ascending: false });

  if (Array.isArray(estados) && estados.length) {
    q = q.in("estado", estados);
  }

  const { data, error } = await q;
  if (error) {
    console.error("Error consultando solicitudes:", error);
    return [];
  }

  const solicitudes = data || [];

  const codigos = [];
  for (const s of solicitudes) {
    for (const d of s.solicitudes_compra_detalle || []) {
      if (d.codigo_barras) codigos.push(d.codigo_barras);
    }
  }

  const mapaCat = await obtenerMapaCatalogoPorCodigos(db, codigos);

  for (const s of solicitudes) {
    const dets = s.solicitudes_compra_detalle || [];
    const provsEnOrden = new Set();

    for (const d of dets) {
      const cat = mapaCat.get(d.codigo_barras);
      if (cat) {
        const factor =
          Number(cat.factor_conversion || 1) > 0
            ? Number(cat.factor_conversion)
            : 1;
        const piezasCaja =
          Number(cat.piezas_por_caja || 1) > 0
            ? Number(cat.piezas_por_caja)
            : 1;
        const costoEnvase = Number(cat.costo_unitario || 0);
        const costoUnitReal = factor > 0 ? costoEnvase / factor : costoEnvase;

        d._factor_conversion = factor;
        d._piezas_por_caja = piezasCaja;
        d._factor_total = factor * piezasCaja;
        d._unidad_mayoreo = cat.unidad_mayoreo || "";
        d._unidad_compra = cat.unidad_compra || "";
        d._costo_envase = costoEnvase;
        d._costo_mayoreo = costoEnvase * piezasCaja;

        if (!Number(d.costo_unitario || 0) && costoUnitReal > 0) {
          d.costo_unitario = Number(costoUnitReal.toFixed(4));
        }

        if (!d.proveedor_sugerido && cat.proveedor_default) {
          d.proveedor_sugerido = cat.proveedor_default;
        }
      } else {
        d._factor_conversion = 1;
        d._piezas_por_caja = 1;
        d._factor_total = 1;
        d._unidad_mayoreo = "";
        d._unidad_compra = "";
        d._costo_envase = Number(d.costo_unitario || 0);
        d._costo_mayoreo = Number(d.costo_unitario || 0);
      }

      if (d.proveedor_sugerido) {
        provsEnOrden.add(String(d.proveedor_sugerido).trim());
      }
    }

    if (!s.proveedor && provsEnOrden.size === 1) {
      s._proveedor_auto = Array.from(provsEnOrden)[0];
    } else {
      s._proveedor_auto = "";
    }
  }

  return solicitudes;
}

async function obtenerProveedoresConocidos(db) {
  if (!db) return [];
  const [{ data: prods }, { data: sols }] = await Promise.all([
    db
      .from("productos_almacen")
      .select("proveedor_default")
      .not("proveedor_default", "is", null)
      .limit(1000),
    db
      .from("solicitudes_compra")
      .select("proveedor")
      .not("proveedor", "is", null)
      .limit(500),
  ]);

  const setProvs = new Set();
  (prods || []).forEach((p) => {
    const v = String(p.proveedor_default || "").trim();
    if (v) setProvs.add(v);
  });
  (sols || []).forEach((s) => {
    const v = String(s.proveedor || "").trim();
    if (v) setProvs.add(v);
  });

  return Array.from(setProvs).sort((a, b) => a.localeCompare(b, "es"));
}

function badgeEstadoSolicitud(estado) {
  const mapa = {
    SOLICITADA: "bg-rose-50 text-rose-700 border-rose-200",
    EN_PEDIDO: "bg-pink-100/80 text-pink-900 border-pink-300",
    RECIBIDA_PARCIAL: "bg-purple-50 text-purple-800 border-purple-200",
    RECIBIDA: "bg-emerald-50 text-emerald-800 border-emerald-200",
    CANCELADA: "bg-slate-100 text-slate-600 border-slate-200",
  };
  const labels = {
    SOLICITADA: "⏳ Solicitada",
    EN_PEDIDO: "🚚 En Pedido",
    RECIBIDA_PARCIAL: "📦 Recibida Parcial",
    RECIBIDA: "✅ Recibida",
    CANCELADA: "✕ Cancelada",
  };
  const cls = mapa[estado] || "bg-slate-100 text-slate-800 border-slate-200";
  return `<span class="inline-flex items-center text-[11px] font-bold px-2.5 py-0.5 rounded-full border ${cls}">${labels[estado] || estado}</span>`;
}

function exportarExcelSolicitud(sol) {
  const ranchoNombre = RANCH_NAMES[sol.id_rancho] || sol.id_rancho;
  const detalles = [...(sol.solicitudes_compra_detalle || [])].sort((a, b) =>
    String(a.nombre_producto || "").localeCompare(
      String(b.nombre_producto || ""),
      "es",
      { sensitivity: "base" },
    ),
  );

  const filas = detalles.map((d, i) => {
    const cantBase = Number(d.cantidad_pedida || d.cantidad_solicitada || 0);
    const costo = Number(d.costo_unitario || 0);
    const { factorTotal, unidadPedido } = obtenerInfoEmpaque(d);
    const equivSug = factorTotal > 1 ? Math.ceil(cantBase / factorTotal) : cantBase;

    return [
      i + 1,
      d.codigo_barras,
      d.nombre_producto,
      d.descripcion_secundaria || "",
      d.unidad_medida,
      d.proveedor_sugerido || sol.proveedor || sol._proveedor_auto || "",
      Number(d.cantidad_solicitada || 0),
      cantBase,
      factorTotal > 1
        ? `${equivSug} ${unidadPedido}`
        : `${cantBase} ${d.unidad_medida}`,
      Number(d.cantidad_recibida || 0),
      costo,
      Number((cantBase * costo).toFixed(2)),
    ];
  });

  descargarExcelEstilizado({
    nombreArchivo: `${sol.folio_solicitud}_${sol.id_rancho}.xlsx`,
    hojas: [
      {
        nombreHoja: "Orden_Compra",
        titulo: `REQUISICIÓN / ORDEN DE COMPRA — ${sol.folio_solicitud}`,
        subtitulo: `Rancho: ${ranchoNombre} • Área: ${sol.area} • Proveedor: ${sol.proveedor || sol._proveedor_auto || "Por asignar"} • Factura: ${sol.folio_factura || "N/A"} • Pago: ${sol.metodo_pago || "N/A"} / ${sol.condicion_pago || "N/A"} (${sol.estado_pago || "PENDIENTE"}) • Estado: ${sol.estado}`,
        encabezados: [
          "#",
          "Código",
          "Producto",
          "Alias / Desc. Secundaria",
          "Unidad Base",
          "Proveedor",
          "Cant. Solicitada",
          "Cant. Pedida (Base)",
          "Equiv. Cajas / Envases",
          "Cant. Recibida",
          "Costo Unit. Base",
          "Subtotal Pedido",
        ],
        filas,
        formatosMoneda: [10, 11],
      },
    ],
  });
}

// ============================================================================
// VISTA 1: REQUISICIONES DE COMPRA (OPCIÓN 1: ROSE & BLUSH)
// ============================================================================
export async function renderVistaRequisiciones(container) {
  const db = getDb();
  const ranchoNombre = RANCH_NAMES[state.activeRanchId] || state.activeRanchId;
  const areaActual =
    state.activeAreaFilter && state.activeAreaFilter !== "TODAS"
      ? state.activeAreaFilter
      : "FARMACIA";

  if (!borradorCabecera.ranchoId) {
    borradorCabecera.ranchoId = state.activeRanchId;
  }
  if (!borradorCabecera.solicitante) {
    borradorCabecera.solicitante =
      state.currentUser?.nombre || state.currentUser?.id_usuario || "";
  }

  container.innerHTML = `<p class="text-slate-500 text-sm">Cargando requisiciones de ${ranchoNombre}...</p>`;

  const [solicitudes, proveedoresList, alertasData] = await Promise.all([
    obtenerSolicitudes(state.activeRanchId),
    obtenerProveedoresConocidos(db),
    obtenerAlertasRancho(state.activeRanchId, "FARMACIA"),
  ]);

  const faltantesCriticosCount = (alertasData?.bajoStock || []).length;
  const ordenesSolicitadasCount = solicitudes.filter(
    (s) => s.estado === "SOLICITADA",
  ).length;
  const pedidosEnCaminoCount = solicitudes.filter(
    (s) => s.estado === "EN_PEDIDO" || s.estado === "RECIBIDA_PARCIAL",
  ).length;

  const datalistProveedoresHtml = proveedoresList
    .map((pv) => `<option value="${pv.replace(/"/g, "")}"></option>`)
    .join("");

  const opcionesRanchoReq = Object.entries(RANCH_NAMES)
    .map(
      ([k, nom]) =>
        `<option value="${k}" ${borradorCabecera.ranchoId === k ? "selected" : ""}>${nom}</option>`,
    )
    .join("");

  const totalBorrador = borradorSolicitudItems.reduce(
    (acc, it) =>
      acc + Number(it.cantidad_solicitada || 0) * Number(it.costo_unitario || 0),
    0,
  );
  const totalUnidadesBorrador = borradorSolicitudItems.reduce(
    (acc, it) => acc + Number(it.cantidad_solicitada || 0),
    0,
  );

  const itemsCarritoHtml = borradorSolicitudItems.length
    ? borradorSolicitudItems
        .map((item, idx) => {
          const cant = Number(item.cantidad_solicitada || 0);
          const cost = Number(item.costo_unitario || 0);
          const sub = cant * cost;
          return `
            <div class="py-3 border-b border-rose-100 last:border-0 space-y-2">
              <div class="flex items-start justify-between gap-2">
                <div class="min-w-0">
                  <div class="font-extrabold text-xs text-slate-900 leading-snug">${item.nombre_producto}</div>
                  <div class="text-[11px] text-slate-500 mt-0.5 tabular-nums">
                    <span class="font-mono text-[10px] text-slate-400">${item.codigo_barras}</span>
                    • ${cant} ${item.unidad_medida} • ${formatoMoneda(cost)} •
                    <span class="font-bold text-slate-800">Subtotal: ${formatoMoneda(sub)}</span>
                  </div>
                  ${item.proveedor_sugerido ? `<div class="text-[10px] text-rose-700 font-semibold mt-0.5">🏭 ${item.proveedor_sugerido}</div>` : ""}
                </div>
                <button type="button" data-borr-del="${idx}"
                  class="btn-borrador-del shrink-0 text-[11px] font-bold text-rose-600 hover:bg-rose-50 px-2 py-1 rounded-lg transition cursor-pointer">
                  Quitar ✕
                </button>
              </div>

              <div class="grid grid-cols-12 gap-1.5">
                <div class="col-span-5">
                  <input type="text" list="datalist-provs-req" data-borr-prov="${idx}" value="${item.proveedor_sugerido || ""}"
                    placeholder="Proveedor..."
                    class="inp-borrador-prov w-full rounded-lg border border-slate-200 focus:border-rose-500 focus:outline-none px-2 py-1 text-[11px] bg-rose-50/30 focus:bg-white" />
                </div>
                <div class="col-span-3">
                  <input type="number" step="0.01" min="0.01" data-borr-idx="${idx}" value="${cant}"
                    title="Cantidad"
                    class="inp-borrador-cant w-full text-right font-bold rounded-lg border border-slate-200 focus:border-rose-500 focus:outline-none px-2 py-1 text-[11px] bg-rose-50/30 focus:bg-white tabular-nums" />
                </div>
                <div class="col-span-4">
                  <input type="number" step="0.01" min="0" data-borr-costo="${idx}" value="${cost}"
                    title="Costo unitario"
                    class="inp-borrador-costo w-full text-right rounded-lg border border-slate-200 focus:border-rose-500 focus:outline-none px-2 py-1 text-[11px] bg-rose-50/30 focus:bg-white tabular-nums" />
                </div>
              </div>
            </div>`;
        })
        .join("")
    : `<div class="py-12 px-4 text-center space-y-2">
        <div class="w-12 h-12 rounded-2xl bg-rose-50 text-rose-500 border border-rose-100 flex items-center justify-center text-xl mx-auto">
          🛒
        </div>
        <div class="font-bold text-xs text-slate-700">Tu requisición está vacía</div>
        <p class="text-[11px] text-slate-400 max-w-xs mx-auto">
          Agrega artículos desde el formulario de la izquierda o usa el botón superior de autollenado.
        </p>
      </div>`;

  const seguimientoHtml = solicitudes.length
    ? solicitudes
        .map((sol) => {
          const dets = [...(sol.solicitudes_compra_detalle || [])].sort(
            (a, b) =>
              String(a.nombre_producto || "").localeCompare(
                String(b.nombre_producto || ""),
                "es",
                { sensitivity: "base" },
              ),
          );
          const fechaCreada = sol.creado_en
            ? new Date(sol.creado_en).toLocaleDateString("es-MX", {
                day: "2-digit",
                month: "short",
                year: "numeric",
              })
            : "";

          const partidasResumen = dets
            .map(
              (d) => `
              <div class="flex items-center justify-between py-1.5 border-b border-rose-100/70 last:border-0 text-xs">
                <div class="min-w-0 pr-2 truncate">
                  <span class="font-semibold text-slate-800">${d.nombre_producto}</span>
                  <span class="font-mono text-[10px] text-slate-400 ml-1">(${d.codigo_barras})</span>
                </div>
                <div class="shrink-0 font-mono text-[11px] text-slate-600">
                  Sol: <b>${d.cantidad_solicitada}</b> ${d.unidad_medida} • Rec: <b class="text-rose-700">${d.cantidad_recibida || 0}</b>
                </div>
              </div>`,
            )
            .join("");

          return `
            <details class="group bg-white rounded-2xl border border-rose-100 shadow-2xs overflow-hidden">
              <summary class="list-none cursor-pointer px-4 py-3 flex flex-wrap items-center justify-between gap-2 hover:bg-rose-50/40 transition">
                <div class="flex flex-wrap items-center gap-2">
                  <span class="font-mono font-extrabold text-xs text-slate-900">${sol.folio_solicitud}</span>
                  <span class="text-[11px] text-slate-500">• ${sol.area} • ${fechaCreada}</span>
                </div>
                <div class="flex items-center gap-2">
                  ${badgeEstadoSolicitud(sol.estado)}
                  <button type="button" data-req-pdf="${sol.id_solicitud}"
                    class="btn-pdf-req text-[11px] bg-emerald-600 hover:bg-emerald-700 text-white px-2.5 py-1 rounded-lg font-semibold transition cursor-pointer">
                    📄 PDF
                  </button>
                  <button type="button" data-req-excel="${sol.id_solicitud}"
                    class="btn-excel-req text-[11px] bg-slate-900 hover:bg-rose-700 text-white px-2.5 py-1 rounded-lg font-semibold transition cursor-pointer">
                    📊 Excel
                  </button>
                </div>
              </summary>
              <div class="px-4 pb-3 pt-1.5 bg-rose-50/30 border-t border-rose-100 space-y-1.5">
                <div class="text-[11px] text-slate-500 flex flex-wrap justify-between gap-2 pb-1">
                  <span>Solicitó: <b class="text-slate-700">${sol.solicitado_por}</b></span>
                  ${sol.proveedor || sol._proveedor_auto ? `<span>Proveedor: <b class="text-rose-800">${sol.proveedor || sol._proveedor_auto}</b></span>` : ""}
                </div>
                ${partidasResumen}
              </div>
            </details>`;
        })
        .join("")
    : `<div class="bg-white p-5 rounded-2xl border border-dashed border-rose-200 text-center text-xs text-slate-400">
        Aún no hay requisiciones registradas en ${ranchoNombre}.
      </div>`;

  const inputBaseCls =
    "w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-xs text-slate-800 placeholder:text-slate-400 focus:border-rose-500 focus:ring-2 focus:ring-rose-500/15 focus:outline-none transition";
  const labelBaseCls = "block text-[11px] font-bold text-slate-700 mb-1";

  container.innerHTML = `
    <datalist id="datalist-provs-req">${datalistProveedoresHtml}</datalist>

    <div class="space-y-5">
      <div class="bg-white rounded-2xl border border-rose-100 shadow-xs p-4 sm:p-5">
        <div class="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-12 gap-4 items-center">
          <div class="xl:col-span-2 border-b sm:border-b-0 sm:border-r border-rose-100 pb-3 sm:pb-0 sm:pr-4">
            <div class="text-[11px] font-semibold text-slate-500">Borrador Actual</div>
            <div class="text-lg font-extrabold text-slate-900 mt-0.5 tabular-nums">
              ${formatoMoneda(totalBorrador)} <span class="text-xs font-semibold text-slate-500">/ ${borradorSolicitudItems.length} part.</span>
            </div>
            <span class="inline-block mt-1 text-[10px] font-bold bg-slate-100 text-slate-600 px-2 py-0.5 rounded-md">
              Modo Borrador
            </span>
          </div>

          <div class="xl:col-span-2 border-b sm:border-b-0 xl:border-r border-rose-100 pb-3 sm:pb-0 xl:pr-4">
            <div class="text-[11px] font-semibold text-slate-500">Faltantes Críticos</div>
            <div class="text-lg font-extrabold text-rose-600 mt-0.5 tabular-nums">
              ${faltantesCriticosCount} artículos
            </div>
            <span class="inline-block mt-1 text-[10px] font-bold bg-rose-50 text-rose-700 border border-rose-200 px-2 py-0.5 rounded-md">
              por debajo del mínimo
            </span>
          </div>

          <div class="xl:col-span-2 border-b sm:border-b-0 sm:border-r border-rose-100 pb-3 sm:pb-0 sm:pr-4">
            <div class="text-[11px] font-semibold text-slate-500">Órdenes Solicitadas</div>
            <div class="text-lg font-extrabold text-slate-900 mt-0.5 tabular-nums">
              ${ordenesSolicitadasCount}
            </div>
            <span class="block mt-1 text-[11px] text-slate-400">
              en revisión por Compras
            </span>
          </div>

          <div class="xl:col-span-2 pb-2 sm:pb-0">
            <div class="text-[11px] font-semibold text-slate-500">Pedidos en Camino</div>
            <div class="text-lg font-extrabold text-slate-900 mt-0.5 tabular-nums">
              ${pedidosEnCaminoCount}
            </div>
            <span class="block mt-1 text-[11px] text-slate-400">
              cargamentos parciales / tránsito
            </span>
          </div>

          <div class="sm:col-span-2 xl:col-span-4 flex xl:justify-end">
            <button type="button" id="btn-autollenar-faltantes-farmacia"
              class="w-full xl:w-auto inline-flex items-center justify-center gap-2 bg-rose-600 hover:bg-rose-700 active:scale-[0.99] text-white text-xs font-extrabold px-5 py-3 rounded-xl shadow-xs cursor-pointer transition">
              <span>⚡</span>
              <span>Autollenar Faltantes de Farmacia (Mín/Máx)</span>
            </button>
          </div>
        </div>
      </div>

      <div class="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        <div class="lg:col-span-7 space-y-5">
          <div>
            <div class="text-[11px] font-extrabold uppercase tracking-wider text-rose-800/80 mb-2 px-1">
              Captura de Artículo
            </div>

            <form id="form-requisicion-clasica" class="bg-white rounded-2xl border border-rose-100 shadow-xs p-5 space-y-4">
              <div class="flex items-start gap-3 border-b border-rose-100/80 pb-3">
                <div class="w-9 h-9 rounded-xl bg-rose-50 text-rose-600 border border-rose-200 flex items-center justify-center text-base shrink-0">
                  📝
                </div>
                <div>
                  <h2 class="font-extrabold text-base text-slate-900">Agregar Artículo a la Requisición</h2>
                  <p class="text-xs text-slate-500">Busca en catálogo por código/nombre o ingresa un artículo nuevo.</p>
                </div>
              </div>

              <div>
                <label class="${labelBaseCls}">Código del Producto</label>
                <div class="flex gap-2">
                  <input id="req-codigo" type="text" placeholder="Escanea o escribe código de barras..."
                    class="${inputBaseCls} font-mono border-rose-200" />
                  <button type="button" id="btn-lupa-producto"
                    class="inline-flex items-center gap-1.5 bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold px-4 rounded-xl shadow-2xs cursor-pointer transition shrink-0">
                    <span>🔍</span>
                    <span>Buscar</span>
                  </button>
                </div>
              </div>

              <div>
                <label class="${labelBaseCls}">Descripción del Producto *</label>
                <input id="req-descripcion" type="text" required placeholder="Nombre del medicamento o artículo..."
                  class="${inputBaseCls} font-semibold" />
              </div>

              <div>
                <label class="${labelBaseCls}">Proveedor Sugerido</label>
                <input id="req-proveedor" type="text" list="datalist-provs-req" value="${borradorCabecera.proveedorSugerido}"
                  placeholder="Proveedor habitual o sugerido..."
                  class="${inputBaseCls}" />
              </div>

              <div class="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div>
                  <label class="${labelBaseCls}">Cantidad a Pedir *</label>
                  <input id="req-cantidad" type="number" step="0.01" min="0.01" required placeholder="0"
                    class="${inputBaseCls} font-extrabold text-slate-900 tabular-nums" />
                </div>

                <div>
                  <label class="${labelBaseCls}">Unidad</label>
                  <select id="req-unidad" class="${inputBaseCls}">
                    <option value="Pieza">Pieza</option>
                    <option value="Frasco">Frasco</option>
                    <option value="Caja">Caja</option>
                    <option value="Bolsa">Bolsa</option>
                    <option value="Mililitro (ml)">Mililitro (ml)</option>
                    <option value="Gramo (g)">Gramo (g)</option>
                    <option value="Litro">Litro</option>
                    <option value="Kilogramo (kg)">Kilogramo (kg)</option>
                    <option value="Paquete">Paquete</option>
                    <option value="Dosis">Dosis</option>
                  </select>
                </div>

                <div>
                  <label class="${labelBaseCls}">Costo Unit. Est. ($)</label>
                  <input id="req-costo" type="number" step="0.01" min="0" value="0"
                    class="${inputBaseCls} tabular-nums" />
                </div>

                <div>
                  <label class="${labelBaseCls}">Área / Categoría</label>
                  <select id="req-tipo-prod" class="${inputBaseCls}">
                    <option value="FARMACIA" ${areaActual === "FARMACIA" ? "selected" : ""}>💊 Farmacia Veterinaria</option>
                    <option value="ALMACEN" ${areaActual === "ALMACEN" ? "selected" : ""}>📦 Almacén General</option>
                    <option value="MANTENIMIENTO" ${areaActual === "MANTENIMIENTO" ? "selected" : ""}>🛠️ Mantenimiento</option>
                    <option value="LIMPIEZA" ${areaActual === "LIMPIEZA" ? "selected" : ""}>🧼 Limpieza y Saneamiento</option>
                  </select>
                </div>
              </div>

              <div class="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label class="${labelBaseCls}">Rancho Destino</label>
                  <select id="req-rancho" class="${inputBaseCls} font-bold">
                    ${opcionesRanchoReq}
                  </select>
                </div>

                <div>
                  <label class="${labelBaseCls}">Fecha Requerida</label>
                  <input id="req-fecha" type="date" value="${borradorCabecera.fechaRequerida}" class="${inputBaseCls}" />
                </div>

                <div>
                  <label class="${labelBaseCls}">Tipo de Compra</label>
                  <select id="req-tipo-compra" class="${inputBaseCls}">
                    <option value="NORMAL" ${borradorCabecera.tipoCompra === "NORMAL" ? "selected" : ""}>Normal (Reposición Mín/Máx)</option>
                    <option value="URGENTE" ${borradorCabecera.tipoCompra === "URGENTE" ? "selected" : ""}>🚨 Urgente</option>
                    <option value="SOBRE_PEDIDO" ${borradorCabecera.tipoCompra === "SOBRE_PEDIDO" ? "selected" : ""}>Sobre Pedido</option>
                    <option value="PRODUCTO_NUEVO" ${borradorCabecera.tipoCompra === "PRODUCTO_NUEVO" ? "selected" : ""}>🆕 Producto Nuevo</option>
                  </select>
                </div>
              </div>

              <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label class="${labelBaseCls}">Alias / Descripción Secundaria</label>
                  <input id="req-alias" type="text" placeholder="Otro nombre comercial o presentación..."
                    class="${inputBaseCls}" />
                </div>
                <div>
                  <label class="${labelBaseCls}">Observaciones / Indicaciones Especiales</label>
                  <input id="req-observacion" type="text" value="${borradorCabecera.observacion}"
                    placeholder="Notas importantes para Compras..."
                    class="${inputBaseCls}" />
                </div>
              </div>

              <div class="pt-1">
                <button type="submit"
                  class="inline-flex items-center gap-2 bg-rose-600 hover:bg-rose-700 active:scale-[0.99] text-white text-xs font-extrabold px-5 py-3 rounded-xl shadow-xs cursor-pointer transition">
                  <span>+</span>
                  <span>Agregar a la Requisición</span>
                </button>
              </div>
            </form>
          </div>

          <div class="space-y-2.5">
            <div class="flex items-center justify-between px-1">
              <span class="text-[11px] font-extrabold uppercase tracking-wider text-rose-800/80">
                Requisiciones Recientes — ${ranchoNombre}
              </span>
              <span class="text-[11px] font-semibold text-slate-400">
                ${solicitudes.length} registrada(s)
              </span>
            </div>
            <div class="space-y-2">${seguimientoHtml}</div>
          </div>
        </div>

        <div class="lg:col-span-5 lg:sticky lg:top-20">
          <div class="text-[11px] font-extrabold uppercase tracking-wider text-rose-800/80 mb-2 px-1">
            Resumen de la Requisición
          </div>

          <div class="bg-white rounded-2xl border border-rose-100 shadow-xs p-5 space-y-4">
            <div class="flex items-center justify-between border-b border-rose-100 pb-3">
              <div class="flex items-center gap-3">
                <div class="w-9 h-9 rounded-xl bg-rose-50 text-rose-600 border border-rose-200 flex items-center justify-center text-base shrink-0">
                  🛒
                </div>
                <div>
                  <h3 class="font-extrabold text-base text-slate-900">
                    Mi Requisición (${borradorSolicitudItems.length} Partida${borradorSolicitudItems.length === 1 ? "" : "s"})
                  </h3>
                  <p class="text-[11px] text-slate-400 font-mono">
                    Borrador activo • ${ranchoNombre}
                  </p>
                </div>
              </div>
            </div>

            <div class="max-h-[380px] overflow-y-auto pr-1">
              ${itemsCarritoHtml}
            </div>

            <div class="bg-rose-50/80 border border-rose-200 rounded-xl p-3.5 space-y-2">
              <div class="flex items-center justify-between text-xs text-slate-600">
                <span>Total Partidas: <b class="text-slate-900">${borradorSolicitudItems.length} artículos</b></span>
                <span>Total Unidades: <b class="text-slate-900 tabular-nums">${Number(totalUnidadesBorrador.toFixed(2))}</b></span>
              </div>
              <div class="flex items-center justify-between pt-1.5 border-t border-rose-200/80">
                <span class="text-xs font-extrabold text-slate-800">Total Estimado:</span>
                <span class="text-lg font-extrabold text-rose-700 tabular-nums">${formatoMoneda(totalBorrador)} MXN</span>
              </div>
            </div>

            <div>
              <label class="${labelBaseCls}">Solicitante</label>
              <input id="req-solicitante" type="text" required value="${borradorCabecera.solicitante}"
                placeholder="Quien solicita este material"
                class="${inputBaseCls} font-semibold" />
            </div>

            <div class="flex items-center gap-2.5 pt-1">
              <button type="button" id="btn-guardar-nueva-solicitud"
                ${borradorSolicitudItems.length === 0 ? "disabled" : ""}
                class="flex-1 inline-flex items-center justify-center gap-2 bg-rose-600 hover:bg-rose-700 disabled:bg-slate-300 disabled:cursor-not-allowed text-white text-xs font-extrabold py-3 px-4 rounded-xl shadow-xs cursor-pointer transition">
                <span>✓</span>
                <span>Enviar Requisición a Compras</span>
              </button>

              ${
                borradorSolicitudItems.length
                  ? `<button type="button" id="btn-limpiar-borrador"
                      class="shrink-0 inline-flex items-center gap-1 text-xs font-bold text-slate-600 hover:text-rose-700 hover:bg-rose-50 px-3 py-3 rounded-xl border border-slate-200 transition cursor-pointer">
                      <span>🗑️</span>
                      <span>Vaciar Borrador</span>
                    </button>`
                  : ""
              }
            </div>
          </div>
        </div>
      </div>
    </div>
  `;

  const sincronizarCabeceraLocal = () => {
    borradorCabecera.ranchoId =
      document.getElementById("req-rancho")?.value || state.activeRanchId;
    borradorCabecera.solicitante =
      document.getElementById("req-solicitante")?.value.trim() || "";
    borradorCabecera.fechaRequerida =
      document.getElementById("req-fecha")?.value || "";
    borradorCabecera.tipoCompra =
      document.getElementById("req-tipo-compra")?.value || "NORMAL";
    borradorCabecera.observacion =
      document.getElementById("req-observacion")?.value.trim() || "";
    borradorCabecera.proveedorSugerido =
      document.getElementById("req-proveedor")?.value.trim() || "";
  };

  document
    .getElementById("btn-autollenar-faltantes-farmacia")
    ?.addEventListener("click", async (ev) => {
      sincronizarCabeceraLocal();
      const btnAuto = ev.currentTarget;
      btnAuto.disabled = true;
      btnAuto.innerHTML = `<span>⏳</span><span>Consultando faltantes de Farmacia...</span>`;

      try {
        const ranchoDestino = borradorCabecera.ranchoId || state.activeRanchId;
        const { bajoStock } = await obtenerAlertasRancho(
          ranchoDestino,
          "FARMACIA",
        );

        if (!bajoStock || !bajoStock.length) {
          mostrarToast(
            `No hay faltantes de Farmacia en ${RANCH_NAMES[ranchoDestino] || ranchoDestino}.`,
            "info",
          );
          return;
        }

        const ordenados = [...bajoStock].sort((a, b) =>
          String(a.nombre || "").localeCompare(String(b.nombre || ""), "es", {
            sensitivity: "base",
          }),
        );

        let agregados = 0;
        for (const p of ordenados) {
          const pedir =
            Number(p.cantidad_pedir || 0) > 0
              ? Number(p.cantidad_pedir)
              : Math.max(
                  1,
                  Number(
                    (
                      Number(p.stock_minimo || 1) - Number(p.stock_total || 0)
                    ).toFixed(3),
                  ),
                );
          const costoRealUnit = obtenerCostoUnitarioRealProducto(p);

          const yaExiste = borradorSolicitudItems.find(
            (x) => x.codigo_barras === p.codigo_barras,
          );
          if (yaExiste) {
            yaExiste.cantidad_solicitada = pedir;
            if (!Number(yaExiste.costo_unitario || 0) && costoRealUnit > 0) {
              yaExiste.costo_unitario = Number(costoRealUnit.toFixed(4));
            }
            if (!yaExiste.proveedor_sugerido && p.proveedor_default) {
              yaExiste.proveedor_sugerido = p.proveedor_default;
            }
          } else {
            borradorSolicitudItems.push({
              codigo_barras: p.codigo_barras,
              nombre_producto: p.nombre,
              descripcion_secundaria: "",
              unidad_medida: p.unidad_medida || "Pieza",
              cantidad_solicitada: pedir,
              costo_unitario: Number(costoRealUnit.toFixed(4)),
              proveedor_sugerido: p.proveedor_default || "",
              area: "FARMACIA",
            });
            agregados++;
          }
        }

        mostrarToast(
          `⚡ Se cargaron ${agregados} producto(s) faltantes de Farmacia.`,
          "success",
        );
        renderVistaRequisiciones(container);
      } finally {
        btnAuto.disabled = false;
        btnAuto.innerHTML = `<span>⚡</span><span>Autollenar Faltantes de Farmacia (Mín/Máx)</span>`;
      }
    });

  const completarDesdeCatalogo = async () => {
    const codRaw = document.getElementById("req-codigo").value.trim();
    const descRaw = document.getElementById("req-descripcion").value.trim();
    const termino = codRaw || descRaw;
    if (!termino) {
      mostrarToast("Escribe un código o nombre para buscar.", "warning");
      return;
    }

    const codNorm = normalizarCodigoInternoEscaneado(termino);
    let prod = await buscarProductoPorCodigo(
      codNorm,
      state.activeRanchId,
      "TODAS",
    );
    if (!prod) {
      const matches = await buscarProductosPorNombre(termino, "TODAS");
      if (matches.length) {
        prod = await buscarProductoPorCodigo(
          matches[0].codigo_barras,
          state.activeRanchId,
          "TODAS",
        );
      }
    }

    if (!prod) {
      mostrarToast(
        "No existe en catálogo: puedes capturarlo como producto nuevo.",
        "info",
      );
      return;
    }

    document.getElementById("req-codigo").value = prod.codigo_barras;
    document.getElementById("req-descripcion").value = prod.nombre;
    document.getElementById("req-costo").value = Number(
      obtenerCostoUnitarioRealProducto(prod).toFixed(4),
    );
    if (prod.proveedor_default) {
      document.getElementById("req-proveedor").value = prod.proveedor_default;
    }
    const selUnidad = document.getElementById("req-unidad");
    if (
      Array.from(selUnidad.options).some((o) => o.value === prod.unidad_medida)
    ) {
      selUnidad.value = prod.unidad_medida;
    }
    if (prod.area) {
      document.getElementById("req-tipo-prod").value = prod.area;
    }
    const faltanteSug =
      Number(prod.stock_maximo || 0) > Number(prod.stock_total || 0)
        ? Number((prod.stock_maximo - prod.stock_total).toFixed(2))
        : 1;
    if (!document.getElementById("req-cantidad").value) {
      document.getElementById("req-cantidad").value = faltanteSug;
    }
    mostrarToast(`Producto cargado: ${prod.nombre}`, "success");
  };

  document
    .getElementById("btn-lupa-producto")
    ?.addEventListener("click", completarDesdeCatalogo);
  document.getElementById("req-codigo")?.addEventListener("change", () => {
    if (document.getElementById("req-codigo").value.trim()) {
      completarDesdeCatalogo();
    }
  });

  document
    .getElementById("form-requisicion-clasica")
    ?.addEventListener("submit", (e) => {
      e.preventDefault();
      sincronizarCabeceraLocal();

      const codInput = document.getElementById("req-codigo").value.trim();
      const codigoFinal = codInput
        ? normalizarCodigoInternoEscaneado(codInput)
        : `NUEVO-${Date.now().toString().slice(-5)}`;
      const nombreProd = document
        .getElementById("req-descripcion")
        .value.trim();
      const cant = Number(document.getElementById("req-cantidad").value || 0);
      const unidad = document.getElementById("req-unidad").value;
      const costo = Number(document.getElementById("req-costo").value || 0);
      const provSug = document.getElementById("req-proveedor").value.trim();
      const alias = document.getElementById("req-alias").value.trim();
      const areaItem = document.getElementById("req-tipo-prod").value;

      if (!nombreProd || cant <= 0) {
        mostrarToast(
          "Captura la descripción y una cantidad mayor a 0.",
          "warning",
        );
        return;
      }

      const existente = borradorSolicitudItems.find(
        (x) =>
          x.codigo_barras === codigoFinal &&
          x.nombre_producto.toUpperCase() === nombreProd.toUpperCase(),
      );
      if (existente) {
        existente.cantidad_solicitada = Number(
          (existente.cantidad_solicitada + cant).toFixed(3),
        );
        if (costo > 0) existente.costo_unitario = costo;
        if (provSug) existente.proveedor_sugerido = provSug;
      } else {
        borradorSolicitudItems.push({
          codigo_barras: codigoFinal,
          nombre_producto: nombreProd,
          descripcion_secundaria: alias,
          unidad_medida: unidad,
          cantidad_solicitada: cant,
          costo_unitario: costo,
          proveedor_sugerido: provSug,
          area: areaItem,
        });
      }

      renderVistaRequisiciones(container);
    });

  document
    .getElementById("btn-limpiar-borrador")
    ?.addEventListener("click", () => {
      borradorSolicitudItems = [];
      renderVistaRequisiciones(container);
    });

  container.querySelectorAll(".inp-borrador-cant").forEach((inp) => {
    inp.addEventListener("change", (e) => {
      const idx = Number(e.target.dataset.borrIdx);
      const val = Number(e.target.value);
      if (val > 0 && borradorSolicitudItems[idx]) {
        borradorSolicitudItems[idx].cantidad_solicitada = val;
        renderVistaRequisiciones(container);
      }
    });
  });

  container.querySelectorAll(".inp-borrador-costo").forEach((inp) => {
    inp.addEventListener("change", (e) => {
      const idx = Number(e.target.dataset.borrCosto);
      const val = Number(e.target.value || 0);
      if (val >= 0 && borradorSolicitudItems[idx]) {
        borradorSolicitudItems[idx].costo_unitario = val;
        renderVistaRequisiciones(container);
      }
    });
  });

  container.querySelectorAll(".inp-borrador-prov").forEach((inp) => {
    inp.addEventListener("change", (e) => {
      const idx = Number(e.target.dataset.borrProv);
      if (borradorSolicitudItems[idx]) {
        borradorSolicitudItems[idx].proveedor_sugerido = e.target.value.trim();
      }
    });
  });

  container.querySelectorAll(".btn-borrador-del").forEach((btn) => {
    btn.addEventListener("click", () => {
      borradorSolicitudItems.splice(Number(btn.dataset.borrDel), 1);
      renderVistaRequisiciones(container);
    });
  });

  document
    .getElementById("btn-guardar-nueva-solicitud")
    ?.addEventListener("click", async (ev) => {
      sincronizarCabeceraLocal();
      if (!db || !borradorSolicitudItems.length) return;

      const btnEmitir = ev.currentTarget;
      btnEmitir.disabled = true;
      btnEmitir.textContent = "Enviando requisición...";

      try {
        const ranchoDestino = borradorCabecera.ranchoId || state.activeRanchId;
        const areaReq =
          borradorSolicitudItems[0]?.area || areaActual || "FARMACIA";
        const folio = generarFolioSolicitud(ranchoDestino);

        const provsUnicos = Array.from(
          new Set(
            borradorSolicitudItems
              .map((i) => String(i.proveedor_sugerido || "").trim())
              .filter(Boolean),
          ),
        );
        const provPrincipal =
          provsUnicos.length === 1
            ? provsUnicos[0]
            : borradorCabecera.proveedorSugerido || null;

        const { data: sol, error } = await db
          .from("solicitudes_compra")
          .insert({
            folio_solicitud: folio,
            id_rancho: ranchoDestino,
            area: areaReq,
            proveedor: provPrincipal,
            fecha_requerida: borradorCabecera.fechaRequerida || null,
            tipo_compra: borradorCabecera.tipoCompra || "NORMAL",
            observaciones: borradorCabecera.observacion || null,
            solicitado_por:
              borradorCabecera.solicitante ||
              state.currentUser?.nombre ||
              "Usuario",
            estado: "SOLICITADA",
          })
          .select("id_solicitud, folio_solicitud")
          .single();

        if (error) {
          mostrarToast("Error al crear requisición: " + error.message, "error");
          return;
        }

        const filas = borradorSolicitudItems.map((it) => ({
          id_solicitud: sol.id_solicitud,
          codigo_barras: it.codigo_barras,
          nombre_producto: it.nombre_producto,
          descripcion_secundaria: it.descripcion_secundaria || null,
          unidad_medida: it.unidad_medida,
          cantidad_solicitada: it.cantidad_solicitada,
          cantidad_pedida: it.cantidad_solicitada,
          cantidad_recibida: 0,
          costo_unitario: Number(it.costo_unitario || 0),
          proveedor_sugerido: it.proveedor_sugerido || null,
        }));

        const { error: errDet } = await db
          .from("solicitudes_compra_detalle")
          .insert(filas);

        if (errDet) {
          mostrarToast("Error guardando partidas: " + errDet.message, "error");
          return;
        }

        borradorSolicitudItems = [];
        borradorCabecera.observacion = "";
        mostrarToast(
          `✅ Requisición ${sol.folio_solicitud} enviada a Compras.`,
          "success",
        );
        renderVistaRequisiciones(container);
      } finally {
        btnEmitir.disabled = false;
      }
    });

  container.querySelectorAll(".btn-excel-req").forEach((btn) => {
    btn.addEventListener("click", () => {
      const sol = solicitudes.find(
        (s) => Number(s.id_solicitud) === Number(btn.dataset.reqExcel),
      );
      if (sol) exportarExcelSolicitud(sol);
    });
  });

  container.querySelectorAll(".btn-pdf-req").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      const sol = solicitudes.find(
        (s) => Number(s.id_solicitud) === Number(btn.dataset.reqPdf),
      );
      if (sol) imprimirOrdenCompraPDF(sol);
    });
  });
}

// ============================================================================
// VISTA 2: COMPRAS E HISTORIAL (AUTO-CONSOLIDACIÓN + FILTROS + PDF UNIFICADO)
// ============================================================================
export async function renderVistaCompras(container) {
  const db = getDb();
  const rolActual = String(state.currentUser?.rol || "").trim().toUpperCase();
  const puedeGestionarPedido = rolActual === "COMPRAS" || rolActual === "ADMIN";
  const ranchoNombre = RANCH_NAMES[state.activeRanchId] || state.activeRanchId;

  container.innerHTML = `<p class="text-slate-500 text-sm">Cargando bandeja de Compras e Historial de ${ranchoNombre}...</p>`;

  // Consolida automáticamente por proveedor todas las solicitudes SOLICITADA
  const cambiosAuto = await autoSepararSolicitudesPorProveedor(
    db,
    state.activeRanchId,
  );
  if (cambiosAuto > 0) {
    mostrarToast(
      `Órdenes agrupadas automáticamente por proveedor.`,
      "info",
    );
  }

  const [solicitudes, proveedoresList] = await Promise.all([
    obtenerSolicitudes(state.activeRanchId),
    obtenerProveedoresConocidos(db),
  ]);

  const datalistProveedoresHtml = proveedoresList
    .map((pv) => `<option value="${pv.replace(/"/g, "")}"></option>`)
    .join("");

  const pendientes = solicitudes.filter((s) => s.estado === "SOLICITADA");
  const enCamino = solicitudes.filter(
    (s) => s.estado === "EN_PEDIDO" || s.estado === "RECIBIDA_PARCIAL",
  );
  const porPagar = solicitudes.filter(
    (s) =>
      s.estado !== "SOLICITADA" &&
      s.estado !== "CANCELADA" &&
      String(s.estado_pago || "PENDIENTE").toUpperCase() !== "PAGADA",
  );
  const historial = solicitudes.filter(
    (s) => s.estado === "RECIBIDA" || s.estado === "CANCELADA",
  );

  const listaActiva =
    filtroTabCompras === "PENDIENTES"
      ? pendientes
      : filtroTabCompras === "EN_CAMINO"
        ? enCamino
        : filtroTabCompras === "POR_PAGAR"
          ? porPagar
          : solicitudes;

  const tarjetasSolicitudes = listaActiva.length
    ? listaActiva
        .map((sol) => {
          const dets = [...(sol.solicitudes_compra_detalle || [])].sort(
            (a, b) =>
              String(a.nombre_producto || "").localeCompare(
                String(b.nombre_producto || ""),
                "es",
                { sensitivity: "base" },
              ),
          );
          const bloqueadoEdicion =
            sol.estado === "RECIBIDA" ||
            sol.estado === "CANCELADA" ||
            !puedeGestionarPedido;

          const totalEst = dets.reduce(
            (acc, d) =>
              acc +
              Number(d.cantidad_pedida || d.cantidad_solicitada || 0) *
                Number(d.costo_unitario || 0),
            0,
          );

          const dCreada = sol.creado_en ? new Date(sol.creado_en) : null;
          const mesIso = dCreada ? dCreada.toISOString().slice(0, 7) : "";
          const fechaIso = dCreada ? dCreada.toISOString().slice(0, 10) : "";
          const horaStr = dCreada
            ? dCreada.toLocaleTimeString("es-MX", {
                hour: "2-digit",
                minute: "2-digit",
                hour12: false,
              })
            : "";

          const fechaFmt = dCreada
            ? dCreada.toLocaleDateString("es-MX", {
                day: "2-digit",
                month: "short",
                year: "numeric",
              })
            : "";

          const provMostrar = sol.proveedor || sol._proveedor_auto || "";
          const metodoPago = sol.metodo_pago || "TRANSFERENCIA";
          const condicionPago = sol.condicion_pago || "CONTADO";
          const estaPagada =
            String(sol.estado_pago || "PENDIENTE").toUpperCase() === "PAGADA";

          const searchStr = `${sol.folio_solicitud || ""} ${sol.folio_factura || ""} ${provMostrar} ${sol.solicitado_por || ""} ${dets.map((d) => `${d.nombre_producto} ${d.codigo_barras} ${d.proveedor_sugerido || ""}`).join(" ")}`
            .toLowerCase()
            .replace(/"/g, "");

          const partidasHtml = dets
            .map((d) => {
              const { factorTotal, unidadPedido } = obtenerInfoEmpaque(d);
              const cantPedBase = Number(
                d.cantidad_pedida || d.cantidad_solicitada || 0,
              );
              const costUBase = Number(d.costo_unitario || 0);

              const cantPedEnvase =
                factorTotal > 1
                  ? Math.ceil(cantPedBase / factorTotal)
                  : Number(cantPedBase.toFixed(2));
              const costUEnvase = Number((costUBase * factorTotal).toFixed(2));
              const subLinea = cantPedEnvase * costUEnvase;

              const equivHtml =
                factorTotal > 1
                  ? `<div class="text-[10px] text-emerald-700 font-semibold mt-0.5">
                      1 ${unidadPedido} = ${factorTotal} ${d.unidad_medida} • Pedido: ${cantPedBase} ${d.unidad_medida}
                    </div>`
                  : "";

              const provRenglonHtml = !bloqueadoEdicion
                ? `<input type="text" list="datalist-provs-compras"
                    data-det-prov="${d.id_detalle}"
                    value="${d.proveedor_sugerido || sol.proveedor || sol._proveedor_auto || ""}"
                    placeholder="Asignar proveedor..."
                    class="inp-det-prov mt-1 w-full rounded-lg border border-rose-200 focus:border-rose-500 focus:outline-none bg-white px-2 py-1 text-[11px] font-semibold" />`
                : d.proveedor_sugerido
                  ? `<div class="text-[10px] text-rose-700 font-semibold mt-0.5">🏭 ${d.proveedor_sugerido}</div>`
                  : "";

              return `
              <div class="grid grid-cols-12 gap-2 items-center py-2 border-b border-rose-100/70 last:border-0 text-xs" data-det-row="${d.id_detalle}">
                <div class="col-span-4 font-semibold text-slate-800">
                  <div class="truncate">${d.nombre_producto}</div>
                  <div class="font-mono text-[10px] text-slate-400">
                    ${d.codigo_barras} (${d.unidad_medida})
                    ${d.descripcion_secundaria ? `• Alias: ${d.descripcion_secundaria}` : ""}
                  </div>
                  ${provRenglonHtml}
                  ${equivHtml}
                </div>
                <div class="col-span-2 text-center font-mono">
                  Sol: <b>${d.cantidad_solicitada}</b>
                  <div class="text-[10px] text-slate-400">${d.unidad_medida}</div>
                </div>
                <div class="col-span-2">
                  <div class="text-[10px] text-center font-bold text-rose-700 mb-0.5">${unidadPedido}</div>
                  <input type="number" step="${factorTotal > 1 ? "1" : "0.01"}" min="0" data-det-id="${d.id_detalle}" data-campo="cantidad_pedida" data-factor="${factorTotal}"
                    value="${cantPedEnvase}"
                    ${bloqueadoEdicion ? "disabled" : ""}
                    class="inp-det-compra w-full text-center font-bold border border-slate-200 focus:border-rose-500 focus:outline-none rounded-lg px-2 py-1.5 bg-white disabled:bg-slate-100 disabled:text-slate-500 tabular-nums" />
                </div>
                <div class="col-span-2">
                  <div class="text-[10px] text-right font-bold text-slate-500 mb-0.5">$ / ${unidadPedido}</div>
                  <input type="number" step="0.01" min="0" data-det-id="${d.id_detalle}" data-campo="costo_unitario" data-factor="${factorTotal}"
                    value="${costUEnvase}"
                    ${bloqueadoEdicion ? "disabled" : ""}
                    class="inp-det-compra w-full text-right border border-slate-200 focus:border-rose-500 focus:outline-none rounded-lg px-2 py-1.5 bg-white disabled:bg-slate-100 disabled:text-slate-500 tabular-nums" />
                </div>
                <div class="col-span-2 flex items-center justify-end gap-1.5 font-mono text-[11px]">
                  <div class="text-right">
                    <div class="font-bold text-slate-800" data-det-sub="${d.id_detalle}">${formatoMoneda(subLinea)}</div>
                    <div class="text-rose-700 font-semibold">Rec: ${d.cantidad_recibida || 0}</div>
                  </div>
                  ${
                    !bloqueadoEdicion && dets.length > 1
                      ? `<button type="button" data-del-det="${d.id_detalle}" title="Quitar partida"
                          class="btn-eliminar-partida text-rose-400 hover:text-rose-700 hover:bg-rose-50 p-1 rounded-lg transition cursor-pointer">
                          🗑️
                        </button>`
                      : ""
                  }
                </div>
              </div>`;
            })
            .join("");

          return `
            <div class="card-compra-item bg-white rounded-2xl border border-rose-100 p-4 sm:p-5 shadow-xs space-y-3.5"
              data-sol-card="${sol.id_solicitud}"
              data-search="${searchStr}"
              data-mes="${mesIso}"
              data-fecha="${fechaIso}"
              data-hora="${horaStr}"
              data-folio="${String(sol.folio_solicitud || "").toLowerCase()}">
              <div class="flex flex-wrap items-center justify-between gap-2 border-b border-rose-100/80 pb-3">
                <div class="flex flex-wrap items-center gap-2">
                  <span class="font-mono font-extrabold text-sm text-slate-900 bg-rose-50 border border-rose-200 px-2.5 py-1 rounded-lg">${sol.folio_solicitud}</span>
                  ${badgeEstadoSolicitud(sol.estado)}
                  ${sol.estado !== "SOLICITADA" ? badgeEstadoPago(sol) : ""}
                  <span class="text-[11px] bg-pink-50 text-pink-800 border border-pink-200 px-2 py-0.5 rounded-md font-bold">${sol.area}</span>
                  ${sol.tipo_compra && sol.tipo_compra !== "NORMAL" ? `<span class="text-[11px] bg-rose-600 text-white px-2 py-0.5 rounded-md font-bold">${sol.tipo_compra}</span>` : ""}
                  <span class="text-xs text-slate-500">Por: <b class="text-slate-700">${sol.solicitado_por}</b> (${fechaFmt}${horaStr ? ` ${horaStr}` : ""})</span>
                  ${sol.fecha_requerida ? `<span class="text-xs text-slate-500">• Req.: <b>${sol.fecha_requerida}</b></span>` : ""}
                </div>
                <div class="flex flex-wrap items-center gap-2">
                  <span class="text-xs font-extrabold text-rose-800 bg-rose-50 border border-rose-200 px-3 py-1 rounded-lg tabular-nums" data-sol-total="${sol.id_solicitud}">Total: ${formatoMoneda(totalEst)}</span>
                  ${
                    puedeGestionarPedido &&
                    sol.estado !== "RECIBIDA" &&
                    sol.estado !== "CANCELADA"
                      ? `<button type="button" data-sol-editar="${sol.id_solicitud}"
                          class="btn-editar-orden text-xs bg-amber-500 hover:bg-amber-600 text-slate-950 px-3 py-1.5 rounded-xl font-bold transition cursor-pointer">
                          ✏️ Editar Orden
                        </button>`
                      : ""
                  }
                  ${
                    sol.estado === "RECIBIDA" || sol.estado === "CANCELADA" || !puedeGestionarPedido
                      ? `<button type="button" data-sol-pdf="${sol.id_solicitud}"
                          class="btn-pdf-sol text-xs bg-emerald-600 hover:bg-emerald-700 text-white px-3 py-1.5 rounded-xl font-bold transition cursor-pointer">
                          📄 Orden PDF
                        </button>`
                      : ""
                  }
                  ${
                    puedeGestionarPedido &&
                    sol.estado !== "SOLICITADA" &&
                    sol.estado !== "CANCELADA" &&
                    !estaPagada
                      ? `<button type="button" data-sol-pagar="${sol.id_solicitud}" data-folio="${sol.folio_solicitud}"
                          class="btn-marcar-pagada text-xs bg-emerald-700 hover:bg-emerald-800 text-white px-3 py-1.5 rounded-xl font-bold transition cursor-pointer">
                          ✓ Marcar Pagada
                        </button>`
                      : ""
                  }
                  <button type="button" data-sol-excel="${sol.id_solicitud}"
                    class="btn-excel-sol text-xs bg-slate-900 hover:bg-rose-700 text-white px-3 py-1.5 rounded-xl font-semibold transition cursor-pointer">
                    📊 Excel
                  </button>
                  ${
                    puedeGestionarPedido &&
                    sol.estado !== "RECIBIDA" &&
                    sol.estado !== "CANCELADA"
                      ? `<button type="button" data-sol-cancelar="${sol.id_solicitud}" data-folio="${sol.folio_solicitud}"
                          class="btn-cancelar-sol text-xs bg-slate-100 hover:bg-rose-100 text-slate-600 hover:text-rose-700 px-2.5 py-1.5 rounded-xl font-semibold transition cursor-pointer">
                          ✕ Cancelar
                        </button>`
                      : ""
                  }
                </div>
              </div>

              ${
                sol.observaciones
                  ? `<div class="text-xs text-slate-700 bg-rose-50/70 border border-rose-200/80 px-3.5 py-2 rounded-xl">
                      📝 <b>Observación:</b> ${sol.observaciones}
                    </div>`
                  : ""
              }

              <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 bg-rose-50/40 p-3 rounded-xl border border-rose-100">
                <div>
                  <label class="block text-[10px] font-bold text-slate-500 uppercase mb-1">Proveedor (Default)</label>
                  <input type="text" list="datalist-provs-compras" data-sol-prov="${sol.id_solicitud}" value="${provMostrar}"
                    placeholder="Auto o para vacíos"
                    ${bloqueadoEdicion ? "disabled" : ""}
                    class="w-full rounded-xl border border-slate-200 focus:border-rose-500 focus:outline-none bg-white px-3 py-2 text-xs font-semibold disabled:bg-slate-100 disabled:text-slate-500" />
                </div>
                <div>
                  <label class="block text-[10px] font-bold text-slate-500 uppercase mb-1">Folio Factura / Nota</label>
                  <input type="text" data-sol-fact="${sol.id_solicitud}" value="${sol.folio_factura || ""}"
                    placeholder="Lo llena Recepción o Compras"
                    ${bloqueadoEdicion ? "disabled" : ""}
                    class="w-full rounded-xl border border-slate-200 focus:border-rose-500 focus:outline-none bg-white px-3 py-2 text-xs font-mono disabled:bg-slate-100 disabled:text-slate-500" />
                </div>
                <div>
                  <label class="block text-[10px] font-bold text-slate-500 uppercase mb-1">Método de Pago</label>
                  <select data-sol-metodo="${sol.id_solicitud}" ${bloqueadoEdicion ? "disabled" : ""}
                    class="w-full rounded-xl border border-slate-200 focus:border-rose-500 focus:outline-none bg-white px-2.5 py-2 text-xs disabled:bg-slate-100 disabled:text-slate-500">
                    <option value="TRANSFERENCIA" ${metodoPago === "TRANSFERENCIA" ? "selected" : ""}>Transferencia (SPEI)</option>
                    <option value="EFECTIVO" ${metodoPago === "EFECTIVO" ? "selected" : ""}>Efectivo / Caja</option>
                    <option value="TARJETA" ${metodoPago === "TARJETA" ? "selected" : ""}>Tarjeta</option>
                    <option value="CHEQUE" ${metodoPago === "CHEQUE" ? "selected" : ""}>Cheque</option>
                  </select>
                </div>
                <div>
                  <label class="block text-[10px] font-bold text-slate-500 uppercase mb-1">Condición</label>
                  <select data-sol-condicion="${sol.id_solicitud}" ${bloqueadoEdicion ? "disabled" : ""}
                    class="w-full rounded-xl border border-slate-200 focus:border-rose-500 focus:outline-none bg-white px-2.5 py-2 text-xs disabled:bg-slate-100 disabled:text-slate-500">
                    <option value="CONTADO" ${condicionPago === "CONTADO" ? "selected" : ""}>Contado</option>
                    <option value="CREDITO_15" ${condicionPago === "CREDITO_15" ? "selected" : ""}>Crédito 15 días</option>
                    <option value="CREDITO_30" ${condicionPago === "CREDITO_30" ? "selected" : ""}>Crédito 30 días</option>
                    <option value="CREDITO_45" ${condicionPago === "CREDITO_45" ? "selected" : ""}>Crédito 45 días</option>
                    <option value="CREDITO_60" ${condicionPago === "CREDITO_60" ? "selected" : ""}>Crédito 60 días</option>
                  </select>
                </div>
                <div class="flex items-end">
                  ${
                    puedeGestionarPedido &&
                    sol.estado !== "RECIBIDA" &&
                    sol.estado !== "CANCELADA"
                      ? `<button type="button" data-sol-pedir="${sol.id_solicitud}"
                          class="btn-emitir-pedido w-full bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-extrabold py-2.5 px-3 rounded-xl shadow-xs cursor-pointer transition">
                          🛒 Guardar Pedido e Imprimir PDF
                        </button>`
                      : `<span class="text-[11px] text-slate-600 font-semibold py-2 leading-tight">
                          ${metodoPago} • ${condicionPago.replace("_", " ")}
                        </span>`
                  }
                </div>
              </div>

              <div class="bg-slate-50/60 rounded-xl px-3.5 py-2 border border-rose-100/80">
                <div class="grid grid-cols-12 gap-2 text-[10px] font-extrabold uppercase tracking-wider text-slate-400 border-b border-rose-100 pb-1.5 mb-1">
                  <div class="col-span-4">Producto / Proveedor</div>
                  <div class="col-span-2 text-center">Solicitado</div>
                  <div class="col-span-2 text-center">Cant. Pedida</div>
                  <div class="col-span-2 text-right">Costo Empaque</div>
                  <div class="col-span-2 text-right">Subtotal / Rec.</div>
                </div>
                ${partidasHtml}
              </div>
            </div>`;
        })
        .join("")
    : `<div class="bg-white p-8 rounded-2xl border border-dashed border-rose-200 text-center text-sm text-slate-400">No hay órdenes en esta pestaña para ${ranchoNombre}.</div>`;

  container.innerHTML = `
    <datalist id="datalist-provs-compras">${datalistProveedoresHtml}</datalist>

    <div class="space-y-5">
      <div class="bg-white rounded-3xl shadow-xs border border-rose-100 overflow-hidden">
        <div class="p-5 sm:p-6 bg-gradient-to-r from-rose-50/80 via-white to-pink-50/60 border-b border-rose-100 flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div class="flex items-start gap-3.5">
            <div class="w-11 h-11 rounded-2xl bg-rose-600 text-white flex items-center justify-center text-xl shadow-xs shrink-0">
              🛒
            </div>
            <div>
              <h2 class="font-extrabold text-lg sm:text-xl text-slate-900 tracking-tight">
                Compras, Órdenes PDF e Historial — ${ranchoNombre}
              </h2>
              <p class="text-xs text-slate-500 mt-0.5">
                Las requisiciones se consolidan automáticamente por proveedor. Al guardar el pedido se abre el PDF listo para imprimir o guardar.
              </p>
            </div>
          </div>
          <div class="flex flex-wrap items-center gap-2 shrink-0">
            ${
              puedeGestionarPedido
                ? `<button type="button" id="btn-nueva-orden-manual"
                    class="bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-extrabold px-4 py-2.5 rounded-2xl shadow-xs cursor-pointer transition">
                    ➕ Nueva Orden Manual
                  </button>`
                : ""
            }
            <button type="button" id="btn-ir-nueva-req-desde-compras"
              class="bg-rose-600 hover:bg-rose-700 text-white text-xs font-extrabold px-4 py-2.5 rounded-2xl shadow-xs cursor-pointer transition">
              + Nueva Requisición
            </button>
          </div>
        </div>

        <div class="p-4 sm:px-6 flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-white">
          <div class="flex flex-wrap gap-2">
            <button type="button" data-tab-compras="PENDIENTES"
              class="btn-tab-compras px-3.5 py-2 rounded-xl text-xs font-bold cursor-pointer transition ${
                filtroTabCompras === "PENDIENTES"
                  ? "bg-rose-600 text-white shadow-xs"
                  : "bg-rose-50/70 text-rose-800 hover:bg-rose-100/80"
              }">
              ⏳ Pendientes (${pendientes.length})
            </button>
            <button type="button" data-tab-compras="EN_CAMINO"
              class="btn-tab-compras px-3.5 py-2 rounded-xl text-xs font-bold cursor-pointer transition ${
                filtroTabCompras === "EN_CAMINO"
                  ? "bg-pink-700 text-white shadow-xs"
                  : "bg-rose-50/70 text-rose-800 hover:bg-rose-100/80"
              }">
              🚚 En Pedido (${enCamino.length})
            </button>
            <button type="button" data-tab-compras="POR_PAGAR"
              class="btn-tab-compras px-3.5 py-2 rounded-xl text-xs font-bold cursor-pointer transition ${
                filtroTabCompras === "POR_PAGAR"
                  ? "bg-amber-600 text-white shadow-xs"
                  : "bg-amber-50 text-amber-800 hover:bg-amber-100"
              }">
              💳 Por Pagar (${porPagar.length})
            </button>
            <button type="button" data-tab-compras="HISTORIAL"
              class="btn-tab-compras px-3.5 py-2 rounded-xl text-xs font-bold cursor-pointer transition ${
                filtroTabCompras === "HISTORIAL"
                  ? "bg-slate-900 text-white shadow-xs"
                  : "bg-rose-50/70 text-rose-800 hover:bg-rose-100/80"
              }">
              📚 Historial (${solicitudes.length} • ${historial.length} cerradas)
            </button>
          </div>

          <div class="flex flex-wrap items-center gap-2">
            <input id="buscador-historial-compras" type="text"
              placeholder="🔍 Filtrar texto (folio, proveedor, producto)..."
              class="w-full sm:w-64 rounded-xl border border-rose-200 bg-rose-50/30 focus:bg-white px-3.5 py-2 text-xs focus:border-rose-500 focus:outline-none transition" />
            ${
              filtroTabCompras === "HISTORIAL"
                ? `
                  <input id="filtro-hist-mes" type="month" title="Filtrar por mes"
                    class="rounded-xl border border-rose-200 bg-white px-2.5 py-2 text-xs focus:border-rose-500 focus:outline-none" />
                  <input id="filtro-hist-fecha" type="date" title="Filtrar por fecha"
                    class="rounded-xl border border-rose-200 bg-white px-2.5 py-2 text-xs focus:border-rose-500 focus:outline-none" />
                  <input id="filtro-hist-hora" type="text" placeholder="Hora (ej. 14:30)"
                    class="w-28 rounded-xl border border-rose-200 bg-white px-2.5 py-2 text-xs focus:border-rose-500 focus:outline-none" />
                  <input id="filtro-hist-orden" type="text" placeholder="Orden / Folio"
                    class="w-32 rounded-xl border border-rose-200 bg-white px-2.5 py-2 text-xs focus:border-rose-500 focus:outline-none" />
                `
                : ""
            }
          </div>
        </div>
      </div>

      <div class="space-y-4">${tarjetasSolicitudes}</div>
    </div>
  `;

  document
    .getElementById("btn-nueva-orden-manual")
    ?.addEventListener("click", () => {
      abrirModalOrdenCompraEditor({
        sol: null,
        proveedoresList,
        onSaved: () => renderVistaCompras(container),
      });
    });

  document
    .getElementById("btn-ir-nueva-req-desde-compras")
    ?.addEventListener("click", () => {
      appHooks.cambiarVista("requisiciones");
    });

  container.querySelectorAll(".btn-tab-compras").forEach((btn) => {
    btn.addEventListener("click", () => {
      filtroTabCompras = btn.dataset.tabCompras;
      renderVistaCompras(container);
    });
  });

  const aplicarFiltrosCompras = () => {
    const q = (
      document.getElementById("buscador-historial-compras")?.value || ""
    )
      .toLowerCase()
      .trim();
    const mes = (
      document.getElementById("filtro-hist-mes")?.value || ""
    ).trim();
    const fecha = (
      document.getElementById("filtro-hist-fecha")?.value || ""
    ).trim();
    const hora = (document.getElementById("filtro-hist-hora")?.value || "")
      .toLowerCase()
      .trim();
    const orden = (document.getElementById("filtro-hist-orden")?.value || "")
      .toLowerCase()
      .trim();

    container.querySelectorAll(".card-compra-item").forEach((card) => {
      const okTexto = !q || (card.dataset.search || "").includes(q);
      const okMes = !mes || card.dataset.mes === mes;
      const okFecha = !fecha || card.dataset.fecha === fecha;
      const okHora =
        !hora || (card.dataset.hora || "").toLowerCase().includes(hora);
      const okOrden = !orden || (card.dataset.folio || "").includes(orden);
      card.style.display =
        okTexto && okMes && okFecha && okHora && okOrden ? "" : "none";
    });
  };

  [
    "buscador-historial-compras",
    "filtro-hist-mes",
    "filtro-hist-fecha",
    "filtro-hist-hora",
    "filtro-hist-orden",
  ].forEach((id) => {
    document.getElementById(id)?.addEventListener("input", aplicarFiltrosCompras);
    document.getElementById(id)?.addEventListener("change", aplicarFiltrosCompras);
  });

  container.querySelectorAll(".inp-det-compra").forEach((inp) => {
    inp.addEventListener("input", () => {
      const card = inp.closest("[data-sol-card]");
      if (!card) return;
      const idSol = card.dataset.solCard;
      let totalCard = 0;

      card.querySelectorAll("[data-det-row]").forEach((row) => {
        const detId = row.dataset.detRow;
        const cPed = Number(
          row.querySelector('[data-campo="cantidad_pedida"]')?.value || 0,
        );
        const cCost = Number(
          row.querySelector('[data-campo="costo_unitario"]')?.value || 0,
        );
        const sub = cPed * cCost;
        totalCard += sub;
        const subEl = row.querySelector(`[data-det-sub="${detId}"]`);
        if (subEl) subEl.textContent = formatoMoneda(sub);
      });

      const totEl = card.querySelector(`[data-sol-total="${idSol}"]`);
      if (totEl) totEl.textContent = `Total: ${formatoMoneda(totalCard)}`;
    });
  });

  container.querySelectorAll(".btn-excel-sol").forEach((btn) => {
    btn.addEventListener("click", () => {
      const sol = solicitudes.find(
        (s) => Number(s.id_solicitud) === Number(btn.dataset.solExcel),
      );
      if (sol) exportarExcelSolicitud(sol);
    });
  });

  container.querySelectorAll(".btn-pdf-sol").forEach((btn) => {
    btn.addEventListener("click", () => {
      const sol = solicitudes.find(
        (s) => Number(s.id_solicitud) === Number(btn.dataset.solPdf),
      );
      if (sol) imprimirOrdenCompraPDF(sol);
    });
  });

  container.querySelectorAll(".btn-editar-orden").forEach((btn) => {
    btn.addEventListener("click", () => {
      const sol = solicitudes.find(
        (s) => Number(s.id_solicitud) === Number(btn.dataset.solEditar),
      );
      if (sol) {
        abrirModalOrdenCompraEditor({
          sol,
          proveedoresList,
          onSaved: () => renderVistaCompras(container),
        });
      }
    });
  });

  container.querySelectorAll(".btn-marcar-pagada").forEach((btn) => {
    btn.addEventListener("click", async () => {
      if (!db || !puedeGestionarPedido) return;
      const idSol = Number(btn.dataset.solPagar);
      const folio = btn.dataset.folio || "";
      if (!confirm(`¿Confirmas marcar como PAGADA la orden ${folio}?`)) return;

      const { error } = await db
        .from("solicitudes_compra")
        .update({ estado_pago: "PAGADA" })
        .eq("id_solicitud", idSol);

      if (error) {
        mostrarToast("Error actualizando pago: " + error.message, "error");
        return;
      }

      mostrarToast(`✅ Orden ${folio} marcada como PAGADA.`, "success");
      renderVistaCompras(container);
    });
  });

  container.querySelectorAll(".btn-cancelar-sol").forEach((btn) => {
    btn.addEventListener("click", async () => {
      if (!db || !puedeGestionarPedido) return;
      const idSol = Number(btn.dataset.solCancelar);
      const folio = btn.dataset.folio || "";
      if (!confirm(`¿Seguro que deseas cancelar la orden ${folio}?`)) return;

      const { error } = await db
        .from("solicitudes_compra")
        .update({ estado: "CANCELADA" })
        .eq("id_solicitud", idSol);

      if (error) {
        mostrarToast("Error cancelando orden: " + error.message, "error");
        return;
      }

      mostrarToast(`Orden ${folio} marcada como CANCELADA.`, "info");
      renderVistaCompras(container);
    });
  });

  container.querySelectorAll(".btn-eliminar-partida").forEach((btn) => {
    btn.addEventListener("click", async () => {
      if (!db || !puedeGestionarPedido) return;
      const detId = Number(btn.dataset.delDet);
      if (!confirm("¿Quitar esta partida de la orden?")) return;

      const { error } = await db
        .from("solicitudes_compra_detalle")
        .delete()
        .eq("id_detalle", detId);

      if (error) {
        mostrarToast("Error quitando partida: " + error.message, "error");
        return;
      }

      mostrarToast("Partida eliminada.", "info");
      renderVistaCompras(container);
    });
  });

  container.querySelectorAll(".btn-emitir-pedido").forEach((btn) => {
    btn.addEventListener("click", async () => {
      if (btn.disabled) return;

      if (!puedeGestionarPedido) {
        mostrarToast(
          "Solo el rol COMPRAS o ADMIN puede emitir pedidos.",
          "warning",
        );
        return;
      }

      if (!db) return;
      const idSol = Number(btn.dataset.solPedir);
      const solObj = solicitudes.find((s) => Number(s.id_solicitud) === idSol);
      const card = container.querySelector(`[data-sol-card="${idSol}"]`);
      if (!card) return;

      const prov = (
        card.querySelector(`[data-sol-prov="${idSol}"]`)?.value || ""
      ).trim();
      const fact = (
        card.querySelector(`[data-sol-fact="${idSol}"]`)?.value || ""
      ).trim();
      const metodoPago =
        card.querySelector(`[data-sol-metodo="${idSol}"]`)?.value ||
        "TRANSFERENCIA";
      const condicionPago =
        card.querySelector(`[data-sol-condicion="${idSol}"]`)?.value ||
        "CONTADO";

      const provsPartidas = Array.from(
        new Set(
          (solObj?.solicitudes_compra_detalle || [])
            .map((d) => String(d.proveedor_sugerido || "").trim())
            .filter(Boolean),
        ),
      );
      const provFinal =
        prov ||
        (provsPartidas.length === 1
          ? provsPartidas[0]
          : provsPartidas.length > 1
            ? "VARIOS"
            : "");

      if (!provFinal) {
        mostrarToast("Captura el proveedor antes de pasar a pedido.", "warning");
        return;
      }

      const textoOriginalBtn = btn.innerHTML;
      btn.disabled = true;
      btn.classList.add("opacity-70", "cursor-wait");
      btn.innerHTML = `⏳ Guardando y abriendo PDF...`;

      try {
        const fechaVenc = calcularFechaVencimiento(condicionPago);

        const inputsDet = card.querySelectorAll(".inp-det-compra");
        const updatesById = new Map();
        inputsDet.forEach((inp) => {
          const detId = Number(inp.dataset.detId);
          const campo = inp.dataset.campo;
          const factor =
            Number(inp.dataset.factor || 1) > 0
              ? Number(inp.dataset.factor)
              : 1;
          const val = Number(inp.value || 0);

          if (!updatesById.has(detId)) updatesById.set(detId, {});
          if (campo === "cantidad_pedida") {
            updatesById.get(detId)[campo] = Number((val * factor).toFixed(3));
          } else if (campo === "costo_unitario") {
            updatesById.get(detId)[campo] = Number((val / factor).toFixed(4));
          }
        });

        card.querySelectorAll(".inp-det-prov").forEach((inp) => {
          const detId = Number(inp.dataset.detProv);
          if (!updatesById.has(detId)) updatesById.set(detId, {});
          updatesById.get(detId).proveedor_sugerido =
            inp.value.trim().toUpperCase() || null;
        });

        const promesasPartidas = Array.from(updatesById.entries()).map(
          async ([detId, vals]) => {
            await db
              .from("solicitudes_compra_detalle")
              .update(vals)
              .eq("id_detalle", detId);

            const detOriginal = (solObj?.solicitudes_compra_detalle || []).find(
              (d) => Number(d.id_detalle) === detId,
            );
            if (
              detOriginal &&
              solObj?.area === "FARMACIA" &&
              !String(detOriginal.codigo_barras || "").startsWith("NUEVO-") &&
              vals.costo_unitario > 0
            ) {
              const factorEnvase =
                Number(detOriginal._factor_conversion || 1) > 0
                  ? Number(detOriginal._factor_conversion)
                  : 1;
              const costoEnvaseActualizado = Number(
                (vals.costo_unitario * factorEnvase).toFixed(2),
              );

              const updateCat = { costo_unitario: costoEnvaseActualizado };
              const provCat =
                vals.proveedor_sugerido ||
                prov ||
                detOriginal.proveedor_sugerido ||
                null;
              if (provCat) updateCat.proveedor_default = provCat;

              await db
                .from("productos_almacen")
                .update(updateCat)
                .eq("codigo_barras", detOriginal.codigo_barras);
            }
          },
        );

        await Promise.all(promesasPartidas);

        const ahoraIso = new Date().toISOString();
        const { error } = await db
          .from("solicitudes_compra")
          .update({
            estado: "EN_PEDIDO",
            proveedor: provFinal,
            folio_factura: fact || null,
            metodo_pago: metodoPago,
            condicion_pago: condicionPago,
            fecha_vencimiento_pago: fechaVenc,
            revisado_por:
              state.currentUser?.nombre ||
              state.currentUser?.id_usuario ||
              "Compras",
            fecha_pedido: ahoraIso,
          })
          .eq("id_solicitud", idSol);

        if (error) {
          mostrarToast("Error al actualizar pedido: " + error.message, "error");
          btn.disabled = false;
          btn.classList.remove("opacity-70", "cursor-wait");
          btn.innerHTML = textoOriginalBtn;
          return;
        }

        // Armar la orden con los datos recién guardados para imprimir / guardar PDF
        const detsActualizados = (solObj?.solicitudes_compra_detalle || []).map((d) => {
          const upd = updatesById.get(Number(d.id_detalle));
          return upd ? { ...d, ...upd } : d;
        });

        const solActualizadaParaPdf = {
          ...solObj,
          estado: "EN_PEDIDO",
          proveedor: provFinal,
          folio_factura: fact || null,
          metodo_pago: metodoPago,
          condicion_pago: condicionPago,
          fecha_vencimiento_pago: fechaVenc,
          revisado_por:
            state.currentUser?.nombre ||
            state.currentUser?.id_usuario ||
            "Compras",
          fecha_pedido: ahoraIso,
          solicitudes_compra_detalle: detsActualizados,
        };

        mostrarToast(
          `🛒 Pedido guardado (${provFinal}). Abriendo Orden PDF...`,
          "success",
        );

        imprimirOrdenCompraPDF(solActualizadaParaPdf);
        renderVistaCompras(container);
      } catch (err) {
        mostrarToast("Error inesperado al guardar: " + err.message, "error");
        btn.disabled = false;
        btn.classList.remove("opacity-70", "cursor-wait");
        btn.innerHTML = textoOriginalBtn;
      }
    });
  });
}

// ============================================================================
// BLOQUE PARA ROL ENTRADAS: APARTADO DE ÓRDENES DE COMPRA PENDIENTES
// ============================================================================
export async function renderPanelRecepcionPedidosEntradas(hostContainer) {
  if (!hostContainer) return;
  const pedidos = await obtenerSolicitudes(state.activeRanchId, [
    "EN_PEDIDO",
    "RECIBIDA_PARCIAL",
  ]);

  const ranchoNombre = RANCH_NAMES[state.activeRanchId] || state.activeRanchId;
  const loteSugeridoAuto = generarLoteAutomatico();

  if (!pedidos.length) {
    hostContainer.innerHTML = `
      <div class="bg-white p-6 rounded-2xl border border-dashed border-slate-300 text-center space-y-1">
        <div class="text-sm font-bold text-slate-700">No hay órdenes de compra pendientes en ${ranchoNombre}</div>
        <p class="text-xs text-slate-400">Cuando Compras marque un pedido como EN_PEDIDO, aparecerá aquí listo para recibir.</p>
      </div>`;
    return;
  }

  hostContainer.innerHTML = `
    <div class="bg-white p-5 rounded-2xl shadow-sm border-2 border-rose-200 space-y-4">
      <div class="flex flex-wrap items-center justify-between gap-2 border-b border-rose-100 pb-3">
        <div>
          <h3 class="font-extrabold text-base text-slate-900">🚚 Órdenes de Compra Pendientes — ${ranchoNombre}</h3>
          <p class="text-xs text-slate-500">Presiona una orden para desplegar sus productos, capturar la factura/remisión, caducidad y cantidades.</p>
        </div>
        <span class="text-xs font-bold bg-rose-50 text-rose-700 border border-rose-200 px-3 py-1 rounded-full">
          ${pedidos.length} pendiente${pedidos.length === 1 ? "" : "s"}
        </span>
      </div>
      <div id="lista-pedidos-recepcion" class="space-y-3"></div>
    </div>
  `;

  const listaBox = document.getElementById("lista-pedidos-recepcion");
  listaBox.innerHTML = pedidos
    .map((ped) => {
      const dets = [...(ped.solicitudes_compra_detalle || [])].sort((a, b) =>
        String(a.nombre_producto || "").localeCompare(
          String(b.nombre_producto || ""),
          "es",
          { sensitivity: "base" },
        ),
      );
      const pendientesCount = dets.filter((d) => {
        const obj = Number(d.cantidad_pedida || d.cantidad_solicitada || 0);
        const rec = Number(d.cantidad_recibida || 0);
        return Math.max(0, obj - rec) > 0;
      }).length;

      const estaAbierta = ordenesRecepcionAbiertas.has(Number(ped.id_solicitud));

      const rowsHtml = dets
        .map((d) => {
          const objetivo = Number(
            d.cantidad_pedida || d.cantidad_solicitada || 0,
          );
          const yaRec = Number(d.cantidad_recibida || 0);
          const pendienteBase = Math.max(
            0,
            Number((objetivo - yaRec).toFixed(3)),
          );
          const { factorTotal, unidadPedido } = obtenerInfoEmpaque(d);
          const yaCompleta = pendienteBase <= 0;
          const pendienteEnvase =
            factorTotal > 1
              ? Math.ceil(pendienteBase / factorTotal)
              : pendienteBase;

          const equivInfo =
            factorTotal > 1
              ? ` • 1 ${unidadPedido} = ${factorTotal} ${d.unidad_medida}`
              : "";

          const searchKey = `${d.nombre_producto || ""} ${d.codigo_barras || ""}`
            .toLowerCase()
            .replace(/"/g, "");

          if (yaCompleta) {
            return `
              <div class="recep-item-row grid grid-cols-1 md:grid-cols-12 gap-2 items-center py-2 px-3 bg-emerald-50/70 rounded-xl border border-emerald-200 text-xs" data-search="${searchKey}">
                <div class="md:col-span-9">
                  <div class="font-bold text-emerald-900">${d.nombre_producto}</div>
                  <div class="font-mono text-[10px] text-emerald-700">${d.codigo_barras} • Recibido: <b>${yaRec}</b> / ${objetivo} ${d.unidad_medida}</div>
                </div>
                <div class="md:col-span-3 text-right">
                  <span class="inline-flex items-center text-[11px] font-bold px-2.5 py-1 rounded-lg bg-emerald-600 text-white">
                    ✓ Completa
                  </span>
                </div>
              </div>`;
          }

          return `
            <div class="recep-item-row grid grid-cols-1 md:grid-cols-12 gap-2.5 items-center py-2.5 px-3 bg-rose-50/40 rounded-xl border border-rose-100 text-xs" data-recep-row="${d.id_detalle}" data-search="${searchKey}">
              <div class="md:col-span-5">
                <div class="font-bold text-slate-900">${d.nombre_producto}</div>
                <div class="font-mono text-[10px] text-slate-500">${d.codigo_barras} • Pendiente: <b>${pendienteBase}</b> / ${objetivo} ${d.unidad_medida}${equivInfo}</div>
              </div>
              <div class="md:col-span-2">
                <label class="block text-[10px] font-semibold text-slate-500">Lote *</label>
                <input type="text" data-r-lote="${d.id_detalle}" value="${loteSugeridoAuto}" placeholder="Ej. LOTE-S1-ABR-2026"
                  class="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-mono focus:border-rose-500 focus:outline-none" />
              </div>
              <div class="md:col-span-2">
                <label class="block text-[10px] font-semibold text-slate-500">Caducidad</label>
                <input type="date" data-r-cad="${d.id_detalle}"
                  class="w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-xs focus:border-rose-500 focus:outline-none" />
              </div>
              <div class="md:col-span-3 flex items-end gap-2">
                <div class="flex-1">
                  <label class="block text-[10px] font-bold text-rose-800">Recibe (${unidadPedido})</label>
                  <input type="number" step="${factorTotal > 1 ? "1" : "0.01"}" min="0" data-r-cant="${d.id_detalle}" data-r-factor="${factorTotal}"
                    value="${pendienteEnvase}"
                    class="w-full rounded-lg border-2 border-rose-500 bg-white px-2.5 py-1.5 text-xs font-extrabold text-right" />
                </div>
                <button type="button" data-recibir-det="${d.id_detalle}" data-sol-id="${ped.id_solicitud}" data-folio="${ped.folio_solicitud}" data-area="${ped.area}" data-code="${d.codigo_barras}" data-nombre="${d.nombre_producto}" data-unidad="${d.unidad_medida}" data-unidad-ped="${unidadPedido}" data-costo="${d.costo_unitario || 0}" data-prov="${ped.proveedor || ped._proveedor_auto || ""}" data-objetivo="${objetivo}" data-yarec="${yaRec}"
                  class="btn-recibir-partida bg-rose-600 hover:bg-rose-700 text-white font-bold px-3 py-2 rounded-lg cursor-pointer transition">
                  ✓
                </button>
              </div>
            </div>`;
        })
        .join("");

      return `
        <details class="group border border-rose-200 rounded-2xl overflow-hidden bg-white shadow-2xs" data-ped-card="${ped.id_solicitud}" ${estaAbierta ? "open" : ""}>
          <summary class="list-none cursor-pointer px-4 py-3.5 bg-rose-50/50 hover:bg-rose-50 flex flex-wrap items-center justify-between gap-2 transition">
            <div class="flex flex-wrap items-center gap-2">
              <span class="font-mono font-extrabold text-sm text-slate-900">${ped.folio_solicitud}</span>
              ${badgeEstadoSolicitud(ped.estado)}
              <span class="text-xs text-slate-700">Prov: <b>${ped.proveedor || ped._proveedor_auto || "N/A"}</b></span>
              <span class="text-[11px] bg-white border border-rose-200 text-rose-800 px-2 py-0.5 rounded-md font-semibold">${ped.area}</span>
              ${ped.folio_factura ? `<span class="text-[11px] bg-emerald-50 border border-emerald-200 text-emerald-800 px-2 py-0.5 rounded-md font-mono font-bold">🧾 ${ped.folio_factura}</span>` : ""}
            </div>
            <div class="flex items-center gap-2">
              <span class="text-xs font-bold text-slate-600">${pendientesCount} partida${pendientesCount === 1 ? "" : "s"} por recibir</span>
              <span class="text-xs font-extrabold text-rose-700 group-open:hidden">Abrir orden ▾</span>
              <span class="text-xs font-extrabold text-slate-500 hidden group-open:inline">Ocultar ▴</span>
            </div>
          </summary>

          <div class="p-4 space-y-3 border-t border-rose-100">
            <div class="grid grid-cols-1 md:grid-cols-12 gap-2.5 items-center bg-slate-50 p-3 rounded-xl border border-slate-200">
              <div class="md:col-span-5 flex items-center gap-2">
                <label class="text-xs font-extrabold text-slate-700 whitespace-nowrap">🧾 Factura / Remisión:</label>
                <input type="text" data-ped-fact="${ped.id_solicitud}" value="${ped.folio_factura || ""}"
                  placeholder="Ej. F-1045"
                  class="flex-1 rounded-lg border-2 border-slate-300 focus:border-rose-500 focus:outline-none bg-white px-2.5 py-1.5 text-xs font-mono font-bold" />
              </div>
              <div class="md:col-span-7">
                <input type="text" data-ped-buscar="${ped.id_solicitud}"
                  placeholder="🔍 Buscar producto o código dentro de esta orden..."
                  class="inp-buscar-en-pedido w-full rounded-lg border border-slate-300 focus:border-rose-500 focus:outline-none bg-white px-3 py-1.5 text-xs" />
              </div>
            </div>
            <div class="space-y-2" data-ped-items="${ped.id_solicitud}">${rowsHtml}</div>
          </div>
        </details>`;
    })
    .join("");

  listaBox.querySelectorAll("details[data-ped-card]").forEach((det) => {
    det.addEventListener("toggle", () => {
      const id = Number(det.dataset.pedCard);
      if (det.open) {
        ordenesRecepcionAbiertas.add(id);
      } else {
        ordenesRecepcionAbiertas.delete(id);
      }
    });
  });

  listaBox.querySelectorAll(".inp-buscar-en-pedido").forEach((inp) => {
    inp.addEventListener("input", () => {
      const solId = inp.dataset.pedBuscar;
      const q = inp.value.toLowerCase().trim();
      const box = listaBox.querySelector(`[data-ped-items="${solId}"]`);
      if (!box) return;
      box.querySelectorAll(".recep-item-row").forEach((row) => {
        const match = !q || (row.dataset.search || "").includes(q);
        row.style.display = match ? "" : "none";
      });
    });
  });

  listaBox.querySelectorAll(".btn-recibir-partida").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const db = getDb();
      if (!db) return;

      const detId = Number(btn.dataset.recibirDet);
      const solId = Number(btn.dataset.solId);
      const folio = btn.dataset.folio;
      const areaPed = btn.dataset.area || "FARMACIA";
      const codigo = btn.dataset.code;
      const nombreProd = btn.dataset.nombre;
      const unidadProd = btn.dataset.unidad || "Pieza";
      const unidadPed = btn.dataset.unidadPed || unidadProd;
      const costoProdBase = Number(btn.dataset.costo || 0);
      const provPed = btn.dataset.prov || "";
      const yaRec = Number(btn.dataset.yarec || 0);

      const lote =
        (listaBox.querySelector(`[data-r-lote="${detId}"]`)?.value || "").trim() ||
        generarLoteAutomatico();
      const cad =
        listaBox.querySelector(`[data-r-cad="${detId}"]`)?.value || null;

      const inpCant = listaBox.querySelector(`[data-r-cant="${detId}"]`);
      const factorRecep =
        Number(inpCant?.dataset.rFactor || 1) > 0
          ? Number(inpCant.dataset.rFactor)
          : 1;
      const cantEnvasesRec = Number(inpCant?.value || 0);
      const cantRec = Number((cantEnvasesRec * factorRecep).toFixed(3));

      const refSuperior = (
        document.getElementById("ent-referencia-doc")?.value || ""
      ).trim();
      const folioFacturaRecep = (
        listaBox.querySelector(`[data-ped-fact="${solId}"]`)?.value || ""
      ).trim() || refSuperior;

      if (!cantEnvasesRec || cantEnvasesRec <= 0) {
        mostrarToast("Ingresa una cantidad recibida mayor a 0.", "warning");
        return;
      }

      btn.disabled = true;

      try {
        const prodExistente = await buscarProductoPorCodigo(
          codigo,
          state.activeRanchId,
          "TODAS",
        );

        const factorEnvase =
          Number(prodExistente?.factor_conversion || 1) > 0
            ? Number(prodExistente.factor_conversion)
            : 1;
        const costoEnvaseSeguro =
          costoProdBase > 0
            ? Number((costoProdBase * factorEnvase).toFixed(2))
            : prodExistente?.costo_unitario || 0;

        await registrarEntradaCompleta({
          codigo_barras: codigo,
          nombre: prodExistente?.nombre || nombreProd,
          principio_activo: prodExistente?.principio_activo || "",
          categoria:
            prodExistente?.categoria ||
            (areaPed === "ALMACEN"
              ? "GENERAL"
              : areaPed === "MANTENIMIENTO"
                ? "REFACCIONES"
                : areaPed === "LIMPIEZA"
                  ? "LIMPIEZA"
                  : "ANTIBIOTICOS"),
          unidad_medida: prodExistente?.unidad_medida || unidadProd,
          stock_minimo: prodExistente?.stock_minimo ?? 2,
          stock_maximo: prodExistente?.stock_maximo ?? 0,
          costo_unitario: costoEnvaseSeguro,
          proveedor_default:
            areaPed === "FARMACIA"
              ? provPed || prodExistente?.proveedor_default || ""
              : undefined,
          id_rancho: state.activeRanchId,
          area: areaPed,
          numero_lote: lote,
          fecha_caducidad: cad,
          ubicacion_anaquel: "",
          cantidad: cantRec,
          motivo_destino: `Recepción pedido ${folio} (${cantEnvasesRec} ${unidadPed})${folioFacturaRecep ? ` - Fact. ${folioFacturaRecep}` : ""}`,
          id_usuario: state.currentUser.id_usuario,
        });

        const nuevoRecibido = Number((yaRec + cantRec).toFixed(3));
        await db
          .from("solicitudes_compra_detalle")
          .update({ cantidad_recibida: nuevoRecibido })
          .eq("id_detalle", detId);

        const { data: todasPartidas } = await db
          .from("solicitudes_compra_detalle")
          .select("cantidad_pedida, cantidad_solicitada, cantidad_recibida")
          .eq("id_solicitud", solId);

        const todoCompleto = (todasPartidas || []).every((p) => {
          const meta = Number(p.cantidad_pedida || p.cantidad_solicitada || 0);
          return Number(p.cantidad_recibida || 0) >= meta;
        });

        const updateSolPayload = {
          estado: todoCompleto ? "RECIBIDA" : "RECIBIDA_PARCIAL",
        }; 
        if (folioFacturaRecep) {
          updateSolPayload.folio_factura = folioFacturaRecep;
        }

        await db
          .from("solicitudes_compra")
          .update(updateSolPayload)
          .eq("id_solicitud", solId);

        if (todoCompleto) {
          ordenesRecepcionAbiertas.delete(solId);
        } else {
          ordenesRecepcionAbiertas.add(solId);
        }

        mostrarToast(
          `✅ Recibido +${cantEnvasesRec} ${unidadPed} (+${cantRec} ${unidadProd}) de ${nombreProd}.`,
          "success",
        );
        await appHooks.actualizarContadorAlertas();
        renderPanelRecepcionPedidosEntradas(hostContainer);
      } catch (err) {
        mostrarToast(err.message, "error");
        btn.disabled = false;
      }
    });
  });
}
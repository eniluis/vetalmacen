// js/compras.js
import { RANCH_NAMES, state } from "./config.js?v=14";
import {
  buscarProductoPorCodigo,
  buscarProductosPorNombre,
  obtenerAlertasRancho,
  registrarEntradaCompleta,
} from "./inventory.js?v=15";
import { mostrarToast } from "./ui.js?v=13";
import {
  appHooks,
  getSupabaseClientProtocolos,
  normalizarCodigoInternoEscaneado,
  formatoMoneda,
  descargarExcelEstilizado,
} from "./helpers.js?v=1";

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

function generarFolioSolicitud(ranchoId) {
  const pref = String(ranchoId || "RCH").slice(0, 3).toUpperCase();
  const stamp = new Date().toISOString().slice(2, 10).replace(/-/g, "");
  const rand = String(Math.floor(100 + Math.random() * 900));
  return `SOL-${pref}-${stamp}-${rand}`;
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
// MODAL DE VISTA PREVIA POR PROVEEDOR (ANTES DE GENERAR / ENVIAR ÓRDENES)
// ============================================================================
function abrirModalVistaPreviaProveedores({
  solObj,
  grupos,
  sinProveedor,
  metodoPago,
  condicionPago,
  folioFactura,
  onConfirm,
}) {
  const existente = document.getElementById("modal-preview-proveedores");
  if (existente) existente.remove();

  const gruposHtml = Array.from(grupos.entries())
    .map(([prov, items]) => {
      const totalProv = items.reduce(
        (acc, it) => acc + Number(it.cantEnvase) * Number(it.costoEnvase),
        0,
      );
      const filas = items
        .map(
          (it) => `
          <div class="flex items-center justify-between gap-2 py-1.5 border-b border-slate-100 last:border-0 text-xs">
            <div class="min-w-0">
              <div class="font-semibold text-slate-800 truncate">${it.nombre_producto}</div>
              <div class="font-mono text-[10px] text-slate-400">${it.codigo_barras}</div>
            </div>
            <div class="shrink-0 text-right tabular-nums">
              <div class="font-bold text-slate-800">${it.cantEnvase} ${it.unidadPedido}</div>
              <div class="text-[10px] text-slate-500">${formatoMoneda(it.costoEnvase)} c/u → <b>${formatoMoneda(it.cantEnvase * it.costoEnvase)}</b></div>
            </div>
          </div>`,
        )
        .join("");

      return `
        <div class="border border-rose-200 rounded-2xl overflow-hidden bg-white shadow-2xs">
          <div class="px-4 py-2.5 bg-rose-50 border-b border-rose-100 flex flex-wrap items-center justify-between gap-2">
            <div>
              <span class="font-extrabold text-sm text-rose-950">🏭 ${prov}</span>
              <span class="text-xs text-rose-700 ml-2">${items.length} partida${items.length === 1 ? "" : "s"}</span>
            </div>
            <span class="font-extrabold text-sm text-rose-700 tabular-nums">${formatoMoneda(totalProv)}</span>
          </div>
          <div class="px-4 py-2 max-h-56 overflow-y-auto">${filas}</div>
        </div>`;
    })
    .join("");

  const alertaSinProvHtml = sinProveedor.length
    ? `<div class="bg-amber-50 border border-amber-300 rounded-2xl p-3.5 text-xs text-amber-900 space-y-1">
        <div class="font-extrabold">⚠️ ${sinProveedor.length} partida(s) sin proveedor asignado</div>
        <p class="text-[11px] text-amber-800">Estos productos <b>no se enviarán</b> todavía y se quedarán en la requisición original como <b>SOLICITADA</b>:</p>
        <div class="font-mono text-[10px] text-amber-900 pt-1">
          ${sinProveedor.map((x) => x.nombre_producto).join(" • ")}
        </div>
      </div>`
    : "";

  const overlay = document.createElement("div");
  overlay.id = "modal-preview-proveedores";
  overlay.className =
    "fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-[1px] flex items-center justify-center p-4";
  overlay.innerHTML = `
    <div class="bg-slate-50 w-full max-w-3xl max-h-[90vh] rounded-3xl shadow-xl border border-rose-200 flex flex-col overflow-hidden">
      <div class="px-5 py-4 bg-white border-b border-rose-100 flex items-center justify-between gap-2">
        <div>
          <h3 class="font-extrabold text-base text-slate-900">👁️ Vista Previa por Proveedor — ${solObj.folio_solicitud}</h3>
          <p class="text-xs text-slate-500">Se crearán <b>${grupos.size}</b> orden(es) independiente(s) en <b>EN_PEDIDO</b> • ${metodoPago} • ${condicionPago.replace("_", " ")}${folioFactura ? ` • Fact.: ${folioFactura}` : ""}</p>
        </div>
        <button type="button" id="btn-cerrar-preview-prov" class="text-slate-400 hover:text-slate-700 font-bold text-lg px-2 cursor-pointer">✕</button>
      </div>

      <div class="p-5 overflow-y-auto space-y-3 flex-1">
        ${alertaSinProvHtml}
        ${gruposHtml}
      </div>

      <div class="px-5 py-3.5 bg-white border-t border-rose-100 flex flex-wrap items-center justify-end gap-2.5">
        <button type="button" id="btn-cancelar-preview-prov"
          class="text-xs font-bold text-slate-600 hover:bg-slate-100 px-4 py-2.5 rounded-xl border border-slate-200 cursor-pointer transition">
          Volver a Editar
        </button>
        <button type="button" id="btn-confirmar-preview-prov"
          class="text-xs font-extrabold bg-emerald-600 hover:bg-emerald-700 text-white px-5 py-2.5 rounded-xl shadow-xs cursor-pointer transition">
          ✅ Confirmar y Generar ${grupos.size} Orden(es)
        </button>
      </div>
    </div>
  `;

  document.body.appendChild(overlay);

  const cerrar = () => overlay.remove();
  overlay.querySelector("#btn-cerrar-preview-prov").onclick = cerrar;
  overlay.querySelector("#btn-cancelar-preview-prov").onclick = cerrar;
  overlay.addEventListener("click", (e) => {
    if (e.target === overlay) cerrar();
  });

  const btnConf = overlay.querySelector("#btn-confirmar-preview-prov");
  btnConf.onclick = async () => {
    btnConf.disabled = true;
    btnConf.textContent = "⏳ Generando órdenes...";
    try {
      await onConfirm();
      cerrar();
    } catch (err) {
      mostrarToast("Error generando órdenes: " + err.message, "error");
      btnConf.disabled = false;
      btnConf.textContent = `✅ Confirmar y Generar ${grupos.size} Orden(es)`;
    }
  };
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
}

// ============================================================================
// VISTA 2: COMPRAS E HISTORIAL (CAPTURA EN CAJAS/ENVASES + CONTROL DE PAGOS)
// ============================================================================
export async function renderVistaCompras(container) {
  const db = getDb();
  const rolActual = String(state.currentUser?.rol || "").trim().toUpperCase();
  const puedeGestionarPedido = rolActual === "COMPRAS" || rolActual === "ADMIN";
  const ranchoNombre = RANCH_NAMES[state.activeRanchId] || state.activeRanchId;

  container.innerHTML = `<p class="text-slate-500 text-sm">Cargando bandeja de Compras e Historial de ${ranchoNombre}...</p>`;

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

          const fechaFmt = sol.creado_en
            ? new Date(sol.creado_en).toLocaleDateString("es-MX", {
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
            <div class="card-compra-item bg-white rounded-2xl border border-rose-100 p-4 sm:p-5 shadow-xs space-y-3.5" data-sol-card="${sol.id_solicitud}" data-search="${searchStr}">
              <div class="flex flex-wrap items-center justify-between gap-2 border-b border-rose-100/80 pb-3">
                <div class="flex flex-wrap items-center gap-2">
                  <span class="font-mono font-extrabold text-sm text-slate-900 bg-rose-50 border border-rose-200 px-2.5 py-1 rounded-lg">${sol.folio_solicitud}</span>
                  ${badgeEstadoSolicitud(sol.estado)}
                  ${sol.estado !== "SOLICITADA" ? badgeEstadoPago(sol) : ""}
                  <span class="text-[11px] bg-pink-50 text-pink-800 border border-pink-200 px-2 py-0.5 rounded-md font-bold">${sol.area}</span>
                  ${sol.tipo_compra && sol.tipo_compra !== "NORMAL" ? `<span class="text-[11px] bg-rose-600 text-white px-2 py-0.5 rounded-md font-bold">${sol.tipo_compra}</span>` : ""}
                  <span class="text-xs text-slate-500">Por: <b class="text-slate-700">${sol.solicitado_por}</b> (${fechaFmt})</span>
                  ${sol.fecha_requerida ? `<span class="text-xs text-slate-500">• Req.: <b>${sol.fecha_requerida}</b></span>` : ""}
                </div>
                <div class="flex flex-wrap items-center gap-2">
                  <span class="text-xs font-extrabold text-rose-800 bg-rose-50 border border-rose-200 px-3 py-1 rounded-lg tabular-nums" data-sol-total="${sol.id_solicitud}">Total: ${formatoMoneda(totalEst)}</span>
                  ${
                    puedeGestionarPedido &&
                    sol.estado !== "SOLICITADA" &&
                    sol.estado !== "CANCELADA" &&
                    !estaPagada
                      ? `<button type="button" data-sol-pagar="${sol.id_solicitud}" data-folio="${sol.folio_solicitud}"
                          class="btn-marcar-pagada text-xs bg-emerald-600 hover:bg-emerald-700 text-white px-3 py-1.5 rounded-xl font-bold transition cursor-pointer">
                          ✓ Marcar Pagada
                        </button>`
                      : ""
                  }
                  ${
                    puedeGestionarPedido && sol.estado === "SOLICITADA"
                      ? `<button type="button" data-sol-preview="${sol.id_solicitud}"
                          class="btn-preview-proveedores text-xs bg-indigo-600 hover:bg-indigo-700 text-white px-3 py-1.5 rounded-xl font-bold transition cursor-pointer">
                          👁️ Vista Previa por Proveedor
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
                          class="btn-emitir-pedido w-full bg-rose-600 hover:bg-rose-700 text-white text-xs font-extrabold py-2.5 px-3 rounded-xl shadow-xs cursor-pointer transition">
                          🛒 Guardar En Pedido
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
                Compras, Pagos e Historial — ${ranchoNombre}
              </h2>
              <p class="text-xs text-slate-500 mt-0.5">
                Asigna proveedores por producto, revisa la vista previa antes de enviar y controla facturas pendientes por pagar.
              </p>
            </div>
          </div>
          <button type="button" id="btn-ir-nueva-req-desde-compras"
            class="bg-rose-600 hover:bg-rose-700 text-white text-xs font-extrabold px-4 py-2.5 rounded-2xl shadow-xs cursor-pointer transition shrink-0">
            + Nueva Requisición
          </button>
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

          <div class="w-full sm:w-72">
            <input id="buscador-historial-compras" type="text"
              placeholder="🔍 Buscar folio, factura, proveedor..."
              class="w-full rounded-xl border border-rose-200 bg-rose-50/30 focus:bg-white px-3.5 py-2 text-xs focus:border-rose-500 focus:outline-none transition" />
          </div>
        </div>
      </div>

      <div class="space-y-4">${tarjetasSolicitudes}</div>
    </div>
  `;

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

  document
    .getElementById("buscador-historial-compras")
    ?.addEventListener("input", (e) => {
      const q = e.target.value.toLowerCase().trim();
      container.querySelectorAll(".card-compra-item").forEach((card) => {
        const match = !q || (card.dataset.search || "").includes(q);
        card.style.display = match ? "" : "none";
      });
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

  container.querySelectorAll(".btn-preview-proveedores").forEach((btn) => {
    btn.addEventListener("click", () => {
      if (!db || !puedeGestionarPedido) return;
      const idSol = Number(btn.dataset.solPreview);
      const solObj = solicitudes.find((s) => Number(s.id_solicitud) === idSol);
      const card = container.querySelector(`[data-sol-card="${idSol}"]`);
      if (!solObj || !card) return;

      const provCabecera = (
        card.querySelector(`[data-sol-prov="${idSol}"]`)?.value || ""
      ).trim();
      const folioFactura = (
        card.querySelector(`[data-sol-fact="${idSol}"]`)?.value || ""
      ).trim();
      const metodoPago =
        card.querySelector(`[data-sol-metodo="${idSol}"]`)?.value ||
        "TRANSFERENCIA";
      const condicionPago =
        card.querySelector(`[data-sol-condicion="${idSol}"]`)?.value ||
        "CONTADO";
      const fechaVenc = calcularFechaVencimiento(condicionPago);

      const dets = solObj.solicitudes_compra_detalle || [];
      const grupos = new Map();
      const sinProveedor = [];

      card.querySelectorAll("[data-det-row]").forEach((row) => {
        const detId = Number(row.dataset.detRow);
        const detOriginal = dets.find((d) => Number(d.id_detalle) === detId);
        if (!detOriginal) return;

        const inpCant = row.querySelector('[data-campo="cantidad_pedida"]');
        const inpCost = row.querySelector('[data-campo="costo_unitario"]');
        const inpProv = row.querySelector(`[data-det-prov="${detId}"]`);

        const factor =
          Number(inpCant?.dataset.factor || 1) > 0
            ? Number(inpCant.dataset.factor)
            : 1;
        const cantEnvase = Number(inpCant?.value || 0);
        const costoEnvase = Number(inpCost?.value || 0);
        const { unidadPedido } = obtenerInfoEmpaque(detOriginal);

        const provLinea = (
          inpProv?.value ||
          provCabecera ||
          detOriginal.proveedor_sugerido ||
          ""
        )
          .trim()
          .toUpperCase();

        const itemInfo = {
          detId,
          detOriginal,
          nombre_producto: detOriginal.nombre_producto,
          codigo_barras: detOriginal.codigo_barras,
          unidadPedido,
          cantEnvase,
          costoEnvase,
          cantidad_pedida: Number((cantEnvase * factor).toFixed(3)),
          costo_unitario: Number((costoEnvase / factor).toFixed(4)),
          proveedor_sugerido: provLinea || null,
        };

        if (!provLinea) {
          sinProveedor.push(itemInfo);
        } else {
          if (!grupos.has(provLinea)) grupos.set(provLinea, []);
          grupos.get(provLinea).push(itemInfo);
        }
      });

      if (grupos.size === 0) {
        mostrarToast(
          "Asigna al menos un proveedor (en la cabecera o en cada producto).",
          "warning",
        );
        return;
      }

      abrirModalVistaPreviaProveedores({
        solObj,
        grupos,
        sinProveedor,
        metodoPago,
        condicionPago,
        folioFactura,
        onConfirm: async () => {
          const todosItems = [
            ...Array.from(grupos.values()).flat(),
            ...sinProveedor,
          ];
          await Promise.all(
            todosItems.map((it) =>
              db
                .from("solicitudes_compra_detalle")
                .update({
                  cantidad_pedida: it.cantidad_pedida,
                  costo_unitario: it.costo_unitario,
                  proveedor_sugerido: it.proveedor_sugerido,
                })
                .eq("id_detalle", it.detId),
            ),
          );

          const entradas = Array.from(grupos.entries());
          for (let i = 0; i < entradas.length; i++) {
            const [provNombre, itemsGrupo] = entradas[i];
            const usarOriginal = i === 0 && sinProveedor.length === 0;

            if (usarOriginal) {
              await db
                .from("solicitudes_compra")
                .update({
                  estado: "EN_PEDIDO",
                  proveedor: provNombre,
                  folio_factura: folioFactura || null,
                  metodo_pago: metodoPago,
                  condicion_pago: condicionPago,
                  fecha_vencimiento_pago: fechaVenc,
                  revisado_por:
                    state.currentUser?.nombre ||
                    state.currentUser?.id_usuario ||
                    "Compras",
                  fecha_pedido: new Date().toISOString(),
                })
                .eq("id_solicitud", idSol);
            } else {
              const nuevoFolio = `${solObj.folio_solicitud}-P${i + 1}`;
              const { data: nuevaSol, error: errNueva } = await db
                .from("solicitudes_compra")
                .insert({
                  folio_solicitud: nuevoFolio,
                  id_rancho: solObj.id_rancho,
                  area: solObj.area,
                  proveedor: provNombre,
                  folio_factura: folioFactura || null,
                  metodo_pago: metodoPago,
                  condicion_pago: condicionPago,
                  fecha_vencimiento_pago: fechaVenc,
                  fecha_requerida: solObj.fecha_requerida || null,
                  tipo_compra: solObj.tipo_compra || "NORMAL",
                  observaciones: `Generada desde ${solObj.folio_solicitud} (${provNombre})`,
                  solicitado_por: solObj.solicitado_por,
                  revisado_por:
                    state.currentUser?.nombre ||
                    state.currentUser?.id_usuario ||
                    "Compras",
                  fecha_pedido: new Date().toISOString(),
                  estado: "EN_PEDIDO",
                })
                .select("id_solicitud")
                .single();

              if (errNueva) throw errNueva;

              const idsMover = itemsGrupo.map((x) => x.detId);
              const { error: errMove } = await db
                .from("solicitudes_compra_detalle")
                .update({ id_solicitud: nuevaSol.id_solicitud })
                .in("id_detalle", idsMover);

              if (errMove) throw errMove;
            }
          }

          mostrarToast(
            `✅ Se generaron ${entradas.length} orden(es) de compra por proveedor.`,
            "success",
          );
          renderVistaCompras(container);
        },
      });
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
      btn.innerHTML = `⏳ Guardando pedido...`;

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
            fecha_pedido: new Date().toISOString(),
          })
          .eq("id_solicitud", idSol);

        if (error) {
          mostrarToast("Error al actualizar pedido: " + error.message, "error");
          btn.disabled = false;
          btn.classList.remove("opacity-70", "cursor-wait");
          btn.innerHTML = textoOriginalBtn;
          return;
        }

        mostrarToast(
          `🛒 Pedido guardado como EN_PEDIDO (${provFinal}).`,
          "success",
        );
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
        <details class="group border border-rose-200 rounded-2xl overflow-hidden bg-white shadow-2xs" data-ped-card="${ped.id_solicitud}">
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
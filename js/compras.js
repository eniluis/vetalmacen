// js/compras.js
import { RANCH_NAMES, AREA_NAMES, state } from "./config.js?v=14";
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

function getDb() {
  const db = getSupabaseClientProtocolos();
  if (!db) {
    mostrarToast("No se encontró conexión activa a Supabase.", "error");
  }
  return db;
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

  const areaFinal =
    areaFilter && areaFilter !== "TODAS"
      ? areaFilter
      : listaBase[0].area || "FARMACIA";

  const folio = generarFolioSolicitud(ranchoId);
  const { data: sol, error: errSol } = await db
    .from("solicitudes_compra")
    .insert({
      folio_solicitud: folio,
      id_rancho: ranchoId,
      area: areaFinal,
      solicitado_por:
        state.currentUser?.nombre || state.currentUser?.id_usuario || "Usuario",
      estado: "SOLICITADA",
      observaciones: "Generada desde alertas de bajo stock",
    })
    .select("id_solicitud, folio_solicitud")
    .single();

  if (errSol) {
    mostrarToast("Error creando solicitud: " + errSol.message, "error");
    return null;
  }

  const partidas = listaBase.map((p) => {
    const pedir =
      Number(p.cantidad_pedir || 0) > 0
        ? Number(p.cantidad_pedir)
        : Math.max(
            1,
            Number(
              (Number(p.stock_minimo || 1) - Number(p.stock_total || 0)).toFixed(3),
            ),
          );
    return {
      id_solicitud: sol.id_solicitud,
      codigo_barras: p.codigo_barras,
      nombre_producto: p.nombre,
      unidad_medida: p.unidad_medida || "Pieza",
      cantidad_solicitada: pedir,
      cantidad_pedida: pedir,
      cantidad_recibida: 0,
      costo_unitario: Number(p.costo_unitario || 0),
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
    `✅ Solicitud ${sol.folio_solicitud} creada con ${partidas.length} producto(s).`,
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
  return data || [];
}

function badgeEstadoSolicitud(estado) {
  const mapa = {
    SOLICITADA: "bg-amber-100 text-amber-900 border-amber-300",
    EN_PEDIDO: "bg-blue-100 text-blue-900 border-blue-300",
    RECIBIDA_PARCIAL: "bg-purple-100 text-purple-900 border-purple-300",
    RECIBIDA: "bg-emerald-100 text-emerald-900 border-emerald-300",
    CANCELADA: "bg-slate-200 text-slate-600 border-slate-300",
  };
  const cls = mapa[estado] || "bg-slate-100 text-slate-800 border-slate-200";
  return `<span class="text-[11px] font-extrabold px-2.5 py-0.5 rounded-full border ${cls}">${estado}</span>`;
}

function exportarExcelSolicitud(sol) {
  const ranchoNombre = RANCH_NAMES[sol.id_rancho] || sol.id_rancho;
  const detalles = sol.solicitudes_compra_detalle || [];

  const filas = detalles.map((d, i) => {
    const cantBase = Number(d.cantidad_pedida || d.cantidad_solicitada || 0);
    const costo = Number(d.costo_unitario || 0);
    return [
      i + 1,
      d.codigo_barras,
      d.nombre_producto,
      d.unidad_medida,
      Number(d.cantidad_solicitada || 0),
      cantBase,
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
        titulo: `SOLICITUD / ORDEN DE COMPRA — ${sol.folio_solicitud}`,
        subtitulo: `Rancho: ${ranchoNombre} • Área: ${sol.area} • Proveedor: ${sol.proveedor || "Por asignar"} • Estado: ${sol.estado}`,
        encabezados: [
          "#",
          "Código",
          "Producto",
          "Unidad",
          "Cant. Solicitada",
          "Cant. Pedida",
          "Cant. Recibida",
          "Costo Unit.",
          "Subtotal Pedido",
        ],
        filas,
        formatosMoneda: [7, 8],
      },
    ],
  });
}

// ============================================================================
// VISTA COMPRAS / SOLICITUDES (CREAR SOLICITUD + REVISAR Y EMITIR PEDIDO)
// ============================================================================
export async function renderVistaCompras(container) {
  const rolActual = String(state.currentUser?.rol || "").trim().toUpperCase();
  const esSoloCompras = rolActual === "COMPRAS";
  const puedeGestionarPedido = esSoloCompras || rolActual === "ADMIN";

  const ranchoNombre = RANCH_NAMES[state.activeRanchId] || state.activeRanchId;
  const areaActual =
    state.activeAreaFilter && state.activeAreaFilter !== "TODAS"
      ? state.activeAreaFilter
      : "FARMACIA";

  container.innerHTML = `<p class="text-slate-500 text-sm">Cargando solicitudes y pedidos de ${ranchoNombre}...</p>`;
  const solicitudes = await obtenerSolicitudes(state.activeRanchId);

  const filasBorrador = borradorSolicitudItems
    .map(
      (item, idx) => `
      <div class="flex items-center justify-between gap-2 py-2 px-3 bg-slate-50 rounded-xl border border-slate-200 text-xs">
        <div class="min-w-0">
          <span class="font-bold text-slate-800">${item.nombre_producto}</span>
          <span class="font-mono text-slate-400 ml-1">(${item.codigo_barras})</span>
        </div>
        <div class="flex items-center gap-2">
          <input type="number" step="0.01" min="0.01" data-borr-idx="${idx}" value="${item.cantidad_solicitada}"
            class="inp-borrador-cant w-20 text-right font-bold border border-slate-300 rounded-lg px-2 py-1" />
          <span class="text-slate-500">${item.unidad_medida}</span>
          <button type="button" data-borr-del="${idx}" class="btn-borrador-del text-red-600 font-bold px-1.5 cursor-pointer">✕</button>
        </div>
      </div>`,
    )
    .join("");

  const tarjetasSolicitudes = solicitudes.length
    ? solicitudes
        .map((sol) => {
          const dets = sol.solicitudes_compra_detalle || [];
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

          const partidasHtml = dets
            .map(
              (d) => `
              <div class="grid grid-cols-12 gap-2 items-center py-1.5 border-b border-slate-100 last:border-0 text-xs">
                <div class="col-span-5 font-semibold text-slate-800 truncate">
                  ${d.nombre_producto}
                  <span class="font-mono text-[10px] text-slate-400 block">${d.codigo_barras} (${d.unidad_medida})</span>
                </div>
                <div class="col-span-2 text-center font-mono">
                  Sol: <b>${d.cantidad_solicitada}</b>
                </div>
                <div class="col-span-2">
                  <input type="number" step="0.01" min="0" data-det-id="${d.id_detalle}" data-campo="cantidad_pedida"
                    value="${d.cantidad_pedida || d.cantidad_solicitada}"
                    ${bloqueadoEdicion ? "disabled" : ""}
                    class="inp-det-compra w-full text-center font-bold border border-slate-300 rounded-lg px-1.5 py-1 bg-white disabled:bg-slate-100 disabled:text-slate-500" />
                </div>
                <div class="col-span-2">
                  <input type="number" step="0.01" min="0" data-det-id="${d.id_detalle}" data-campo="costo_unitario"
                    value="${d.costo_unitario || 0}"
                    ${bloqueadoEdicion ? "disabled" : ""}
                    class="inp-det-compra w-full text-right border border-slate-300 rounded-lg px-1.5 py-1 bg-white disabled:bg-slate-100 disabled:text-slate-500" />
                </div>
                <div class="col-span-1 text-right font-mono text-[11px] text-emerald-700 font-bold">
                  Rec: ${d.cantidad_recibida || 0}
                </div>
              </div>`,
            )
            .join("");

          return `
            <div class="bg-white rounded-2xl border border-slate-200 p-4 shadow-sm space-y-3" data-sol-card="${sol.id_solicitud}">
              <div class="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-2.5">
                <div class="flex flex-wrap items-center gap-2">
                  <span class="font-mono font-extrabold text-sm text-slate-900">${sol.folio_solicitud}</span>
                  ${badgeEstadoSolicitud(sol.estado)}
                  <span class="text-xs bg-slate-100 text-slate-700 px-2 py-0.5 rounded font-semibold">${sol.area}</span>
                  <span class="text-xs text-slate-500">Por: <b>${sol.solicitado_por}</b></span>
                </div>
                <div class="flex items-center gap-2">
                  <span class="text-xs font-bold text-slate-800">Est.: ${formatoMoneda(totalEst)}</span>
                  <button type="button" data-sol-excel="${sol.id_solicitud}"
                    class="btn-excel-sol text-xs bg-slate-800 hover:bg-slate-900 text-white px-2.5 py-1.5 rounded-lg font-semibold cursor-pointer">
                    📊 Excel
                  </button>
                </div>
              </div>

              <div class="grid grid-cols-1 sm:grid-cols-3 gap-2 bg-slate-50 p-2.5 rounded-xl border border-slate-200">
                <div>
                  <label class="block text-[10px] font-bold text-slate-500 uppercase">Proveedor</label>
                  <input type="text" data-sol-prov="${sol.id_solicitud}" value="${sol.proveedor || ""}"
                    placeholder="Nombre del proveedor"
                    ${bloqueadoEdicion ? "disabled" : ""}
                    class="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-semibold disabled:bg-slate-100 disabled:text-slate-500" />
                </div>
                <div>
                  <label class="block text-[10px] font-bold text-slate-500 uppercase">Folio Factura / Nota</label>
                  <input type="text" data-sol-fact="${sol.id_solicitud}" value="${sol.folio_factura || ""}"
                    placeholder="Opcional al pedir o recibir"
                    ${bloqueadoEdicion ? "disabled" : ""}
                    class="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs disabled:bg-slate-100 disabled:text-slate-500" />
                </div>
                <div class="flex items-end gap-2">
                  ${
                    puedeGestionarPedido &&
                    sol.estado !== "RECIBIDA" &&
                    sol.estado !== "CANCELADA"
                      ? `<button type="button" data-sol-pedir="${sol.id_solicitud}"
                          class="btn-emitir-pedido w-full bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold py-2 px-3 rounded-lg cursor-pointer">
                          🛒 Guardar y Marcar En Pedido
                        </button>`
                      : `<span class="text-xs text-slate-500 italic py-1.5">${
                          sol.proveedor
                            ? `Prov: ${sol.proveedor}`
                            : sol.estado === "SOLICITADA"
                              ? "Pendiente de revisión por Compras"
                              : "Cerrada"
                        }</span>`
                  }
                </div>
              </div>

              <div class="bg-slate-50/60 rounded-xl px-3 py-1.5 border border-slate-100">
                ${partidasHtml}
              </div>
            </div>`;
        })
        .join("")
    : `<div class="bg-white p-8 rounded-2xl border border-dashed border-slate-300 text-center text-sm text-slate-400">No hay solicitudes de compra registradas en ${ranchoNombre}.</div>`;

  container.innerHTML = `
    <div class="space-y-6">
      <div class="bg-white p-5 rounded-2xl shadow-sm border border-slate-200 space-y-4">
        <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${esSoloCompras ? "" : "border-b border-slate-100 pb-3"}">
          <div>
            <h2 class="font-bold text-lg text-slate-900">🧾 Órdenes y Solicitudes de Compra — ${ranchoNombre}</h2>
            <p class="text-xs text-slate-500">${
              esSoloCompras
                ? "Revisa las solicitudes recibidas, asigna proveedor y costos, descarga el Excel o márcalas como <b>EN_PEDIDO</b>."
                : "Crea solicitudes para que el área de Compras las cotice y emita el pedido."
            }</p>
          </div>
          ${
            !esSoloCompras
              ? `<button type="button" id="btn-gen-sol-faltantes"
                  class="bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold px-4 py-2.5 rounded-xl cursor-pointer">
                  🚨 Crear Solicitud desde Faltantes (${areaActual})
                </button>`
              : ""
          }
        </div>

        ${
          !esSoloCompras
            ? `<div class="bg-emerald-50/50 border border-emerald-200 rounded-xl p-3.5 space-y-3">
                <div class="text-xs font-bold text-emerald-950">➕ Nueva Solicitud Manual</div>
                <form id="form-agregar-borrador-compra" class="flex flex-col sm:flex-row gap-2">
                  <input id="inp-compra-buscar" type="text" placeholder="Código de barras o nombre del producto..."
                    class="flex-1 rounded-xl border border-emerald-300 bg-white px-3 py-2 text-xs font-semibold" />
                  <input id="inp-compra-cant" type="number" step="0.01" min="0.01" value="1"
                    class="w-24 rounded-xl border border-emerald-300 bg-white px-3 py-2 text-xs font-bold text-right" />
                  <button type="submit" class="bg-slate-900 hover:bg-emerald-700 text-white text-xs font-bold px-4 py-2 rounded-xl cursor-pointer">
                    + Agregar
                  </button>
                </form>

                <div id="lista-borrador-compra" class="space-y-2">${filasBorrador}</div>

                ${
                  borradorSolicitudItems.length
                    ? `<button type="button" id="btn-guardar-nueva-solicitud"
                        class="w-full bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold py-2.5 rounded-xl cursor-pointer">
                        ✅ Emitir Solicitud (${borradorSolicitudItems.length} producto(s))
                      </button>`
                    : ""
                }
              </div>`
            : ""
        }
      </div>

      <div class="space-y-4">${tarjetasSolicitudes}</div>
    </div>
  `;

  document
    .getElementById("btn-gen-sol-faltantes")
    ?.addEventListener("click", async () => {
      const creada = await crearSolicitudDesdeFaltantes(
        state.activeRanchId,
        state.activeAreaFilter,
      );
      if (creada) renderVistaCompras(container);
    });

  document
    .getElementById("form-agregar-borrador-compra")
    ?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const raw = document.getElementById("inp-compra-buscar").value.trim();
      const cant = Number(document.getElementById("inp-compra-cant").value || 0);
      if (!raw || cant <= 0) return;

      const codNorm = normalizarCodigoInternoEscaneado(raw);
      let prod = await buscarProductoPorCodigo(
        codNorm,
        state.activeRanchId,
        "TODAS",
      );
      if (!prod) {
        const matches = await buscarProductosPorNombre(raw, "TODAS");
        if (matches.length) {
          prod = await buscarProductoPorCodigo(
            matches[0].codigo_barras,
            state.activeRanchId,
            "TODAS",
          );
        }
      }

      if (!prod) {
        mostrarToast("Producto no encontrado en el catálogo.", "warning");
        return;
      }

      const existente = borradorSolicitudItems.find(
        (x) => x.codigo_barras === prod.codigo_barras,
      );
      if (existente) {
        existente.cantidad_solicitada = Number(
          (existente.cantidad_solicitada + cant).toFixed(3),
        );
      } else {
        borradorSolicitudItems.push({
          codigo_barras: prod.codigo_barras,
          nombre_producto: prod.nombre,
          unidad_medida: prod.unidad_medida || "Pieza",
          cantidad_solicitada: cant,
          costo_unitario: Number(prod.costo_unitario || 0),
        });
      }

      document.getElementById("inp-compra-buscar").value = "";
      document.getElementById("inp-compra-cant").value = "1";
      renderVistaCompras(container);
    });

  container.querySelectorAll(".inp-borrador-cant").forEach((inp) => {
    inp.addEventListener("change", (e) => {
      const idx = Number(e.target.dataset.borrIdx);
      const val = Number(e.target.value);
      if (val > 0 && borradorSolicitudItems[idx]) {
        borradorSolicitudItems[idx].cantidad_solicitada = val;
      }
    });
  });

  container.querySelectorAll(".btn-borrador-del").forEach((btn) => {
    btn.addEventListener("click", () => {
      borradorSolicitudItems.splice(Number(btn.dataset.borrDel), 1);
      renderVistaCompras(container);
    });
  });

  document
    .getElementById("btn-guardar-nueva-solicitud")
    ?.addEventListener("click", async () => {
      const db = getDb();
      if (!db || !borradorSolicitudItems.length) return;

      const folio = generarFolioSolicitud(state.activeRanchId);
      const { data: sol, error } = await db
        .from("solicitudes_compra")
        .insert({
          folio_solicitud: folio,
          id_rancho: state.activeRanchId,
          area: areaActual,
          solicitado_por:
            state.currentUser?.nombre ||
            state.currentUser?.id_usuario ||
            "Usuario",
          estado: "SOLICITADA",
        })
        .select("id_solicitud, folio_solicitud")
        .single();

      if (error) {
        mostrarToast("Error al crear solicitud: " + error.message, "error");
        return;
      }

      const filas = borradorSolicitudItems.map((it) => ({
        id_solicitud: sol.id_solicitud,
        codigo_barras: it.codigo_barras,
        nombre_producto: it.nombre_producto,
        unidad_medida: it.unidad_medida,
        cantidad_solicitada: it.cantidad_solicitada,
        cantidad_pedida: it.cantidad_solicitada,
        cantidad_recibida: 0,
        costo_unitario: it.costo_unitario,
      }));

      await db.from("solicitudes_compra_detalle").insert(filas);
      borradorSolicitudItems = [];
      mostrarToast(`✅ Solicitud ${sol.folio_solicitud} registrada.`, "success");
      renderVistaCompras(container);
    });

  container.querySelectorAll(".btn-excel-sol").forEach((btn) => {
    btn.addEventListener("click", () => {
      const sol = solicitudes.find(
        (s) => Number(s.id_solicitud) === Number(btn.dataset.solExcel),
      );
      if (sol) exportarExcelSolicitud(sol);
    });
  });

  container.querySelectorAll(".btn-emitir-pedido").forEach((btn) => {
    btn.addEventListener("click", async () => {
      if (!puedeGestionarPedido) {
        mostrarToast(
          "Solo el rol COMPRAS o ADMIN puede emitir pedidos.",
          "warning",
        );
        return;
      }

      const db = getDb();
      if (!db) return;
      const idSol = Number(btn.dataset.solPedir);
      const card = container.querySelector(`[data-sol-card="${idSol}"]`);
      if (!card) return;

      const prov = (
        card.querySelector(`[data-sol-prov="${idSol}"]`)?.value || ""
      ).trim();
      const fact = (
        card.querySelector(`[data-sol-fact="${idSol}"]`)?.value || ""
      ).trim();

      if (!prov) {
        mostrarToast("Captura el proveedor antes de pasar a pedido.", "warning");
        return;
      }

      const inputsDet = card.querySelectorAll(".inp-det-compra");
      const updatesById = new Map();
      inputsDet.forEach((inp) => {
        const detId = Number(inp.dataset.detId);
        const campo = inp.dataset.campo;
        if (!updatesById.has(detId)) updatesById.set(detId, {});
        updatesById.get(detId)[campo] = Number(inp.value || 0);
      });

      for (const [detId, vals] of updatesById.entries()) {
        await db
          .from("solicitudes_compra_detalle")
          .update(vals)
          .eq("id_detalle", detId);
      }

      const { error } = await db
        .from("solicitudes_compra")
        .update({
          estado: "EN_PEDIDO",
          proveedor: prov,
          folio_factura: fact || null,
          revisado_por:
            state.currentUser?.nombre ||
            state.currentUser?.id_usuario ||
            "Compras",
          fecha_pedido: new Date().toISOString(),
        })
        .eq("id_solicitud", idSol);

      if (error) {
        mostrarToast("Error al actualizar pedido: " + error.message, "error");
        return;
      }

      mostrarToast("🛒 Pedido actualizado y marcado como EN_PEDIDO.", "success");
      renderVistaCompras(container);
    });
  });
}

// ============================================================================
// BLOQUE PARA ROL ENTRADAS: RECEPCIÓN DE PEDIDOS EN ALMACÉN
// ============================================================================
export async function renderPanelRecepcionPedidosEntradas(hostContainer) {
  if (!hostContainer) return;
  const pedidos = await obtenerSolicitudes(state.activeRanchId, [
    "EN_PEDIDO",
    "RECIBIDA_PARCIAL",
  ]);

  if (!pedidos.length) {
    hostContainer.innerHTML = "";
    return;
  }

  hostContainer.innerHTML = `
    <div class="bg-white p-5 rounded-2xl shadow-sm border-2 border-blue-200 space-y-4">
      <div>
        <h3 class="font-bold text-base text-slate-900">🚚 Pedidos Pendientes de Recepción en ${RANCH_NAMES[state.activeRanchId] || state.activeRanchId}</h3>
        <p class="text-xs text-slate-500">Captura lote, caducidad, anaquel y cantidad que llega hoy para sumar al stock y registrar la entrada en Kardex.</p>
      </div>
      <div id="lista-pedidos-recepcion" class="space-y-4"></div>
    </div>
  `;

  const listaBox = document.getElementById("lista-pedidos-recepcion");
  listaBox.innerHTML = pedidos
    .map((ped) => {
      const dets = ped.solicitudes_compra_detalle || [];
      const rowsHtml = dets
        .map((d) => {
          const objetivo = Number(
            d.cantidad_pedida || d.cantidad_solicitada || 0,
          );
          const yaRec = Number(d.cantidad_recibida || 0);
          const pendiente = Math.max(0, Number((objetivo - yaRec).toFixed(3)));

          return `
            <div class="grid grid-cols-1 md:grid-cols-12 gap-2 items-center py-2.5 px-3 bg-slate-50 rounded-xl border border-slate-200 text-xs" data-recep-row="${d.id_detalle}">
              <div class="md:col-span-4">
                <div class="font-bold text-slate-900">${d.nombre_producto}</div>
                <div class="font-mono text-[10px] text-slate-500">${d.codigo_barras} • Pendiente: <b>${pendiente}</b> / ${objetivo} ${d.unidad_medida}</div>
              </div>
              <div class="md:col-span-2">
                <label class="block text-[10px] font-semibold text-slate-500">Lote</label>
                <input type="text" data-r-lote="${d.id_detalle}" placeholder="Ej. L-2026"
                  class="w-full rounded-lg border border-slate-300 bg-white px-2 py-1 text-xs" />
              </div>
              <div class="md:col-span-2">
                <label class="block text-[10px] font-semibold text-slate-500">Caducidad</label>
                <input type="date" data-r-cad="${d.id_detalle}"
                  class="w-full rounded-lg border border-slate-300 bg-white px-2 py-1 text-xs" />
              </div>
              <div class="md:col-span-2">
                <label class="block text-[10px] font-semibold text-slate-500">Anaquel</label>
                <input type="text" data-r-anaq="${d.id_detalle}" placeholder="Ej. Refri 1"
                  class="w-full rounded-lg border border-slate-300 bg-white px-2 py-1 text-xs" />
              </div>
              <div class="md:col-span-2 flex items-end gap-1.5">
                <div class="flex-1">
                  <label class="block text-[10px] font-bold text-emerald-800">Recibe</label>
                  <input type="number" step="0.01" min="0" data-r-cant="${d.id_detalle}"
                    value="${pendiente}"
                    class="w-full rounded-lg border-2 border-emerald-500 bg-white px-2 py-1 text-xs font-extrabold text-right" />
                </div>
                <button type="button" data-recibir-det="${d.id_detalle}" data-sol-id="${ped.id_solicitud}" data-folio="${ped.folio_solicitud}" data-area="${ped.area}" data-code="${d.codigo_barras}" data-nombre="${d.nombre_producto}" data-unidad="${d.unidad_medida}" data-costo="${d.costo_unitario || 0}" data-objetivo="${objetivo}" data-yarec="${yaRec}"
                  class="btn-recibir-partida bg-emerald-600 hover:bg-emerald-700 text-white font-bold px-2.5 py-1.5 rounded-lg cursor-pointer">
                  ✓
                </button>
              </div>
            </div>`;
        })
        .join("");

      return `
        <div class="border border-slate-200 rounded-2xl p-4 space-y-2.5">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <div class="flex items-center gap-2">
              <span class="font-mono font-extrabold text-sm text-slate-900">${ped.folio_solicitud}</span>
              ${badgeEstadoSolicitud(ped.estado)}
              <span class="text-xs text-slate-600">Prov: <b>${ped.proveedor || "N/A"}</b></span>
            </div>
            <span class="text-xs text-slate-500">Área: <b>${ped.area}</b></span>
          </div>
          <div class="space-y-2">${rowsHtml}</div>
        </div>`;
    })
    .join("");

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
      const costoProd = Number(btn.dataset.costo || 0);
      const yaRec = Number(btn.dataset.yarec || 0);

      const lote = (
        listaBox.querySelector(`[data-r-lote="${detId}"]`)?.value || ""
      ).trim();
      const cad =
        listaBox.querySelector(`[data-r-cad="${detId}"]`)?.value || null;
      const anaquel = (
        listaBox.querySelector(`[data-r-anaq="${detId}"]`)?.value || ""
      ).trim();
      const cantRec = Number(
        listaBox.querySelector(`[data-r-cant="${detId}"]`)?.value || 0,
      );

      if (!lote) {
        mostrarToast("Captura el número de lote para recibir.", "warning");
        return;
      }
      if (!cantRec || cantRec <= 0) {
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
                : "ANTIBIOTICOS"),
          unidad_medida: prodExistente?.unidad_medida || unidadProd,
          stock_minimo: prodExistente?.stock_minimo ?? 2,
          stock_maximo: prodExistente?.stock_maximo ?? 0,
          costo_unitario: costoProd || prodExistente?.costo_unitario || 0,
          id_rancho: state.activeRanchId,
          area: areaPed,
          numero_lote: lote,
          fecha_caducidad: cad,
          ubicacion_anaquel: anaquel,
          cantidad: cantRec,
          motivo_destino: `Recepción pedido ${folio}`,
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

        await db
          .from("solicitudes_compra")
          .update({
            estado: todoCompleto ? "RECIBIDA" : "RECIBIDA_PARCIAL",
          })
          .eq("id_solicitud", solId);

        mostrarToast(
          `✅ Recibido +${cantRec} ${unidadProd} de ${nombreProd} (${folio}).`,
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
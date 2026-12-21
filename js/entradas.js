// js/entradas.js
import {
  RANCH_NAMES,
  AREA_NAMES,
  CATEGORIAS_ALMACEN,
  UNIDADES_MEDIDA,
  state,
} from "./config.js?v=14";
import {
  buscarProductoPorCodigo,
  buscarProductosPorNombre,
  registrarEntradaCompleta,
  obtenerHistorialKardex,
  obtenerAlertasRancho,
} from "./inventory.js?v=15";
import { mostrarToast } from "./ui.js?v=13";
import { renderPanelRecepcionPedidosEntradas } from "./compras.js?v=2";
import {
  appHooks,
  normalizarCodigoInternoEscaneado,
  imprimirEtiquetaCodigo,
  exportarExcelFaltantesCompras,
} from "./helpers.js?v=1";

let referenciaRecepcionActual = "";
let filtroFaltantesEntradasRancho = null;
let filtroFaltantesEntradasArea = null;

function construirMotivoEntrada() {
  const ref = (referenciaRecepcionActual || "").trim();
  return ref ? `Entrada por escaneo | ${ref}` : "Entrada por escaneo";
}

export async function renderVistaEntradasLector(
  container,
  codigoInicial = "",
  productoPrellenado = null,
  cantidadSugerida = "",
) {
  const areaActual =
    state.activeAreaFilter && state.activeAreaFilter !== "TODAS"
      ? state.activeAreaFilter
      : "FARMACIA";

  container.innerHTML = `
    <div class="space-y-6">
      <!-- BARRA SUPERIOR: RANCHO, ÁREA Y FACTURA / REMISIÓN -->
      <div class="bg-white p-5 rounded-2xl shadow-sm border border-slate-200 space-y-4">
        <div class="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3">
          <div>
            <h2 class="font-bold text-lg text-slate-900">📥 Recepción de Pedidos y Entradas</h2>
            <p class="text-xs text-slate-500">Selecciona una <b>Orden de Compra pendiente</b> para recibirla, o usa el escáner manual si llega mercancía sin orden.</p>
          </div>
          <button type="button" id="btn-toggle-cam-entradas" class="text-xs bg-emerald-600 hover:bg-emerald-700 text-white px-3.5 py-2 rounded-xl font-semibold cursor-pointer">
            📷 Activar Cámara
          </button>
        </div>

        <div class="grid grid-cols-1 sm:grid-cols-3 gap-3 bg-emerald-50/60 p-3.5 rounded-xl border border-emerald-200">
          <div>
            <label class="block text-[11px] font-bold text-emerald-950 uppercase mb-1">📍 Rancho Destino</label>
            <select id="ent-rancho-selector" class="w-full rounded-xl border border-emerald-300 bg-white px-3 py-2 text-xs font-bold text-slate-800">
              ${Object.entries(RANCH_NAMES)
                .map(
                  ([k, nom]) =>
                    `<option value="${k}" ${state.activeRanchId === k ? "selected" : ""}>${nom}</option>`,
                )
                .join("")}
            </select>
          </div>

          <div>
            <label class="block text-[11px] font-bold text-emerald-950 uppercase mb-1">🏷️ Área del Almacén</label>
            <select id="ent-area-selector" class="w-full rounded-xl border border-emerald-300 bg-white px-3 py-2 text-xs font-bold text-slate-800">
              <option value="FARMACIA" ${areaActual === "FARMACIA" ? "selected" : ""}>💊 Farmacia</option>
              <option value="ALMACEN" ${areaActual === "ALMACEN" ? "selected" : ""}>📦 Almacén General</option>
              <option value="MANTENIMIENTO" ${areaActual === "MANTENIMIENTO" ? "selected" : ""}>🛠️ Mantenimiento</option>
              <option value="TODAS" ${state.activeAreaFilter === "TODAS" ? "selected" : ""}>🌐 Todas</option>
            </select>
          </div>

          <div>
            <label class="block text-[11px] font-bold text-emerald-950 uppercase mb-1">🧾 Factura / Remisión / Proveedor</label>
            <input id="ent-referencia-doc" type="text" value="${referenciaRecepcionActual}" placeholder="Ej. Fact. 4820 - Proveedor"
              class="w-full rounded-xl border border-emerald-300 bg-white px-3 py-2 text-xs font-semibold text-slate-800" />
          </div>
        </div>
      </div>

      <!-- APARTADO PRINCIPAL: ÓRDENES DE COMPRA PENDIENTES -->
      <div id="panel-pedidos-pendientes-recepcion"></div>

      <!-- ESCÁNER / ENTRADA MANUAL (SECUNDARIO) -->
      <div class="bg-white p-5 rounded-2xl shadow-sm border border-slate-200 space-y-3">
        <div class="text-xs font-bold text-slate-600 uppercase tracking-wider">
          Entrada Manual o por Código de Barras (sin orden previa)
        </div>
        <div id="reader-entradas" class="hidden w-full max-w-md mx-auto overflow-hidden rounded-xl bg-slate-900"></div>
        <form id="form-lector-entradas" class="flex flex-col sm:flex-row gap-2">
          <input id="input-lector-entradas" type="text" value="${codigoInicial}"
            placeholder="Escanea código de barras o escribe código/nombre..."
            class="flex-1 rounded-xl border-2 border-emerald-500 bg-white px-3.5 py-2.5 text-sm font-mono font-semibold focus:outline-none" />
          <button type="submit" class="bg-slate-900 hover:bg-emerald-700 text-white px-5 py-2.5 rounded-xl text-sm font-bold cursor-pointer">
            Consultar Código
          </button>
        </form>
        <div id="sugerencias-lector-entradas" class="space-y-1"></div>
        <div id="panel-formulario-entrada-rol"></div>
      </div>

      <div id="panel-ultimas-entradas-turno"></div>
    </div>
  `;

  document
    .getElementById("ent-rancho-selector")
    .addEventListener("change", async (e) => {
      state.activeRanchId = e.target.value;
      appHooks.actualizarBadgesCabecera();
      await appHooks.actualizarContadorAlertas();
      cargarUltimasEntradasTurno();
      await renderPanelRecepcionPedidosEntradas(
        document.getElementById("panel-pedidos-pendientes-recepcion"),
      );
    });

  document
    .getElementById("ent-area-selector")
    .addEventListener("change", async (e) => {
      state.activeAreaFilter = e.target.value;
      appHooks.actualizarBadgesCabecera();
      await appHooks.actualizarContadorAlertas();
      cargarUltimasEntradasTurno();
      await renderPanelRecepcionPedidosEntradas(
        document.getElementById("panel-pedidos-pendientes-recepcion"),
      );
    });

  document
    .getElementById("ent-referencia-doc")
    .addEventListener("input", (e) => {
      referenciaRecepcionActual = e.target.value;
    });

  const btnCamEnt = document.getElementById("btn-toggle-cam-entradas");
  btnCamEnt.addEventListener("click", async () => {
    const readerBox = document.getElementById("reader-entradas");
    const scanner = appHooks.scanner;
    if (scanner && scanner.isCameraRunning) {
      await scanner.stopCamera();
      readerBox.classList.add("hidden");
      btnCamEnt.textContent = "📷 Activar Cámara";
      btnCamEnt.classList.replace("bg-red-600", "bg-emerald-600");
    } else if (scanner) {
      try {
        readerBox.classList.remove("hidden");
        await scanner.startCamera("reader-entradas");
        btnCamEnt.textContent = "Detener Cámara";
        btnCamEnt.classList.replace("bg-emerald-600", "bg-red-600");
      } catch (err) {
        mostrarToast(err.message, "error");
      }
    }
  });

  document
    .getElementById("form-lector-entradas")
    .addEventListener("submit", async (e) => {
      e.preventDefault();
      const val = document.getElementById("input-lector-entradas").value.trim();
      if (!val) return;
      await evaluarCodigoParaEntrada(val, "MANUAL");
    });

  if (codigoInicial || productoPrellenado) {
    renderizarFormularioEntradaRol(
      document.getElementById("panel-formulario-entrada-rol"),
      codigoInicial,
      productoPrellenado,
      !productoPrellenado,
      cantidadSugerida,
    );
  } else {
    document.getElementById("panel-formulario-entrada-rol").innerHTML = "";
  }

  setTimeout(() => {
    const inp = document.getElementById("input-lector-entradas");
    if (inp && !codigoInicial && !productoPrellenado) inp.focus();
  }, 120);

  await cargarUltimasEntradasTurno();
  await renderPanelRecepcionPedidosEntradas(
    document.getElementById("panel-pedidos-pendientes-recepcion"),
  );
}

export async function evaluarCodigoParaEntrada(codigoRaw, source = "MANUAL") {
  const codigoNormalizado = normalizarCodigoInternoEscaneado(codigoRaw);
  const inputLector = document.getElementById("input-lector-entradas");
  if (inputLector) inputLector.value = codigoNormalizado;

  const scanner = appHooks.scanner;
  if (source === "CAMARA" && scanner && scanner.isCameraRunning) {
    await scanner.stopCamera();
    const readerBox = document.getElementById("reader-entradas");
    if (readerBox) readerBox.classList.add("hidden");
    const btnCamEnt = document.getElementById("btn-toggle-cam-entradas");
    if (btnCamEnt) {
      btnCamEnt.textContent = "Activar Cámara";
      btnCamEnt.classList.replace("bg-red-600", "bg-emerald-600");
    }
  }

  const panelForm = document.getElementById("panel-formulario-entrada-rol");
  if (!panelForm) return;

  panelForm.innerHTML = `<div class="bg-white p-5 rounded-2xl border border-slate-200 text-center text-sm text-slate-500">Verificando si <b>${codigoNormalizado}</b> existe en el almacén...</div>`;

  let producto = await buscarProductoPorCodigo(
    codigoNormalizado,
    state.activeRanchId,
    "TODAS",
  );

  if (!producto && source === "MANUAL") {
    const coincidencias = await buscarProductosPorNombre(codigoRaw, "TODAS");
    if (coincidencias.length === 1) {
      producto = await buscarProductoPorCodigo(
        coincidencias[0].codigo_barras,
        state.activeRanchId,
        "TODAS",
      );
    } else if (coincidencias.length > 1) {
      const sugBox = document.getElementById("sugerencias-lector-entradas");
      if (sugBox) {
        sugBox.innerHTML = coincidencias
          .map(
            (p) => `
            <button type="button" data-code="${p.codigo_barras}"
              class="btn-sug-entrada w-full text-left px-3 py-2 rounded-lg bg-slate-50 hover:bg-emerald-50 border border-slate-200 text-xs flex justify-between">
              <span class="font-semibold text-slate-800">${p.nombre}</span>
              <span class="font-mono text-slate-500">${p.codigo_barras}</span>
            </button>`,
          )
          .join("");
        sugBox.querySelectorAll(".btn-sug-entrada").forEach((b) => {
          b.addEventListener("click", () => {
            sugBox.innerHTML = "";
            evaluarCodigoParaEntrada(b.dataset.code, "MANUAL");
          });
        });
      }
      panelForm.innerHTML = "";
      return;
    }
  }

  const esNuevoEnAlmacen = !producto;
  renderizarFormularioEntradaRol(
    panelForm,
    producto ? producto.codigo_barras : codigoNormalizado,
    producto,
    esNuevoEnAlmacen,
    "",
  );
}

function renderizarFormularioEntradaRol(
  panelForm,
  codigo,
  producto,
  esNuevoEnAlmacen,
  cantidadSugerida = "",
) {
  const ranchoNombre = RANCH_NAMES[state.activeRanchId] || state.activeRanchId;
  const areaSeleccionada =
    (producto && producto.area) ||
    (state.activeAreaFilter && state.activeAreaFilter !== "TODAS"
      ? state.activeAreaFilter
      : "FARMACIA");

  const selArea = document.getElementById("ent-area-selector");
  if (selArea && producto && producto.area) {
    selArea.value = producto.area;
  }

  const ultimoLote =
    producto && producto.lotes && producto.lotes.length
      ? producto.lotes[producto.lotes.length - 1]
      : null;

  const bannerEstado = esNuevoEnAlmacen
    ? `
      <div class="bg-amber-50 border-2 border-amber-300 rounded-xl p-3.5 flex flex-wrap items-center justify-between gap-2">
        <div>
          <span class="text-xs font-extrabold uppercase bg-amber-400 text-slate-950 px-2 py-0.5 rounded-full mr-2">Nuevo en Almacén</span>
          <span class="text-xs font-semibold text-amber-950">El código <b>${codigo}</b> no se ha tenido registrado antes. Completa su alta e imprime etiqueta si lo requiere.</span>
        </div>
        <button type="button" id="btn-print-nuevo-ent" class="text-xs bg-slate-900 hover:bg-slate-800 text-white px-3 py-1.5 rounded-lg font-semibold cursor-pointer">
          🖨️ Etiqueta 80mm
        </button>
      </div>`
    : `
      <div class="bg-emerald-50 border border-emerald-200 rounded-xl p-3.5 flex flex-wrap items-center justify-between gap-2">
        <div>
          <span class="text-xs font-extrabold uppercase bg-emerald-600 text-white px-2 py-0.5 rounded-full mr-2">Ya Existe en Catálogo</span>
          <span class="text-xs font-bold text-emerald-950">${producto.nombre}</span>
          <span class="text-xs text-emerald-700 ml-2">Stock actual en ${ranchoNombre}: <b>${producto.stock_total} ${producto.unidad_medida}</b></span>
        </div>
        <button type="button" id="btn-print-existente-ent" class="text-xs bg-slate-800 hover:bg-slate-900 text-white px-3 py-1.5 rounded-lg font-semibold cursor-pointer">
          🖨️ Etiqueta 80mm
        </button>
      </div>`;

  const categoriasOpts = CATEGORIAS_ALMACEN.filter(
    (c) => areaSeleccionada === "TODAS" || c.area === areaSeleccionada,
  )
    .map(
      (c) =>
        `<option value="${c.code}" ${producto && producto.categoria === c.code ? "selected" : ""}>${c.label}</option>`,
    )
    .join("");

  const unidadesOpts = UNIDADES_MEDIDA.map(
    (u) =>
      `<option value="${u}" ${producto && producto.unidad_medida === u ? "selected" : ""}>${u}</option>`,
  ).join("");

  panelForm.innerHTML = `
    <form id="form-guardar-entrada-rol" class="bg-white p-5 rounded-2xl shadow-sm border border-slate-200 space-y-4">
      ${bannerEstado}

      <div class="grid grid-cols-1 md:grid-cols-3 gap-3">
        <div>
          <label class="block text-xs font-semibold text-slate-500 mb-1">Código de Barras *</label>
          <input id="ent-rol-codigo" type="text" required value="${codigo}" ${producto ? "readonly" : ""}
            class="w-full rounded-xl border border-slate-300 bg-slate-50 px-3 py-2 text-sm font-mono font-bold" />
        </div>
        <div>
          <label class="block text-xs font-semibold text-slate-500 mb-1">Nombre del Producto *</label>
          <input id="ent-rol-nombre" type="text" required value="${producto ? producto.nombre : ""}" ${producto ? "readonly" : ""}
            class="w-full rounded-xl border border-slate-300 ${producto ? "bg-slate-50" : "bg-white"} px-3 py-2 text-sm font-semibold" />
        </div>
        <div>
          <label class="block text-xs font-semibold text-slate-500 mb-1">Principio Activo / Detalle</label>
          <input id="ent-rol-principio" type="text" value="${producto && producto.principio_activo ? producto.principio_activo : ""}"
            class="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm" />
        </div>
      </div>

      <div class="grid grid-cols-1 md:grid-cols-3 gap-3">
        <div>
          <label class="block text-xs font-semibold text-slate-500 mb-1">Categoría *</label>
          <select id="ent-rol-categoria" class="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm">
            ${categoriasOpts}
          </select>
        </div>
        <div>
          <label class="block text-xs font-semibold text-slate-500 mb-1">Unidad de Medida *</label>
          <select id="ent-rol-unidad" class="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm">
            ${unidadesOpts}
          </select>
        </div>
        <div>
          <label class="block text-xs font-semibold text-slate-500 mb-1">Costo Unitario $ (Opcional)</label>
          <input id="ent-rol-costo" type="number" step="0.01" min="0"
            value="${producto && producto.costo_unitario ? producto.costo_unitario : ""}"
            class="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm" />
        </div>
      </div>

      <div class="grid grid-cols-1 md:grid-cols-6 gap-3 pt-2 border-t border-slate-100">
        <div>
          <label class="block text-xs font-semibold text-slate-500 mb-1">Número de Lote *</label>
          <input id="ent-rol-lote" type="text" required placeholder="Ej. L-2026A"
            class="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm" />
        </div>
        <div>
          <label class="block text-xs font-semibold text-slate-500 mb-1">Caducidad</label>
          <input id="ent-rol-caducidad" type="date"
            class="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm" />
        </div>
        <div>
          <label class="block text-xs font-bold text-emerald-800 mb-1">Cantidad Entra *</label>
          <input id="ent-rol-cantidad" type="number" step="0.01" min="0.01" required
            value="${cantidadSugerida}"
            class="w-full rounded-xl border-2 border-emerald-500 bg-emerald-50/40 px-3 py-2 text-sm font-extrabold" />
        </div>
        <div>
          <label class="block text-xs font-semibold text-slate-500 mb-1">Stock Mínimo</label>
          <input id="ent-rol-min" type="number" step="0.01" min="0"
            value="${producto ? producto.stock_minimo : 2}"
            class="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm" />
        </div>
        <div>
          <label class="block text-xs font-semibold text-slate-500 mb-1">Stock Máximo</label>
          <input id="ent-rol-max" type="number" step="0.01" min="0"
            value="${producto ? producto.stock_maximo || 0 : 0}"
            class="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm" />
        </div>
        <div>
          <label class="block text-xs font-semibold text-slate-500 mb-1">Anaquel / Refri</label>
          <input id="ent-rol-anaquel" type="text"
            value="${ultimoLote && ultimoLote.ubicacion_anaquel ? ultimoLote.ubicacion_anaquel : ""}"
            placeholder="Ej. Refri 1"
            class="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm" />
        </div>
      </div>

      <button type="submit" class="w-full bg-emerald-600 hover:bg-emerald-700 text-white font-bold py-3 rounded-xl text-sm cursor-pointer">
        ✅ Registrar Entrada en ${ranchoNombre}
      </button>
    </form>
  `;

  const printHandler = () => {
    const nom =
      document.getElementById("ent-rol-nombre").value.trim() ||
      "Producto VetAlmacén";
    const lote = document.getElementById("ent-rol-lote").value.trim();
    const cad = document.getElementById("ent-rol-caducidad").value;
    const sub = [lote ? `Lote: ${lote}` : "", cad ? `Cad: ${cad}` : ""]
      .filter(Boolean)
      .join(" • ");
    imprimirEtiquetaCodigo(codigo, nom, sub);
  };
  document
    .getElementById("btn-print-nuevo-ent")
    ?.addEventListener("click", printHandler);
  document
    .getElementById("btn-print-existente-ent")
    ?.addEventListener("click", printHandler);

  document
    .getElementById("form-guardar-entrada-rol")
    .addEventListener("submit", async (e) => {
      e.preventDefault();
      const ranchoSel =
        document.getElementById("ent-rancho-selector")?.value ||
        state.activeRanchId;
      const areaSel =
        document.getElementById("ent-area-selector")?.value || "FARMACIA";
      const codFinal = document
        .getElementById("ent-rol-codigo")
        .value.trim()
        .toUpperCase();

      try {
        const res = await registrarEntradaCompleta({
          codigo_barras: codFinal,
          nombre: document.getElementById("ent-rol-nombre").value.trim(),
          principio_activo: document
            .getElementById("ent-rol-principio")
            .value.trim(),
          categoria: document.getElementById("ent-rol-categoria").value,
          unidad_medida: document.getElementById("ent-rol-unidad").value,
          stock_minimo: document.getElementById("ent-rol-min").value,
          stock_maximo: document.getElementById("ent-rol-max").value,
          costo_unitario: document.getElementById("ent-rol-costo").value,
          id_rancho: ranchoSel,
          area: areaSel !== "TODAS" ? areaSel : null,
          numero_lote: document.getElementById("ent-rol-lote").value.trim(),
          fecha_caducidad:
            document.getElementById("ent-rol-caducidad").value || null,
          ubicacion_anaquel: document
            .getElementById("ent-rol-anaquel")
            .value.trim(),
          cantidad: document.getElementById("ent-rol-cantidad").value,
          motivo_destino: construirMotivoEntrada(),
          id_usuario: state.currentUser.id_usuario,
        });

        if (res.offline) {
          mostrarToast(
            "Guardado offline. Se subirá al recuperar red.",
            "warning",
          );
        } else {
          mostrarToast(
            `✅ Entrada registrada en ${RANCH_NAMES[ranchoSel] || ranchoSel}.`,
            "success",
          );
          await appHooks.actualizarContadorAlertas();
          renderVistaEntradasLector(document.getElementById("view-container"));
        }
      } catch (err) {
        mostrarToast(err.message, "error");
      }
    });

  setTimeout(() => {
    const inpLote = document.getElementById("ent-rol-lote");
    if (inpLote && !esNuevoEnAlmacen) inpLote.focus();
  }, 120);
}

async function cargarUltimasEntradasTurno() {
  const box = document.getElementById("panel-ultimas-entradas-turno");
  if (!box) return;

  try {
    const movs = await obtenerHistorialKardex(
      state.activeRanchId,
      20,
      state.activeAreaFilter,
    );
    const mias = (movs || []).filter(
      (m) =>
        m.tipo_movimiento === "ENTRADA" &&
        m.id_usuario === state.currentUser.id_usuario,
    );

    if (!mias.length) {
      box.innerHTML = `<div class="bg-white p-4 rounded-2xl border border-slate-200 text-xs text-slate-400">Aún no has registrado entradas en este rancho/área.</div>`;
      return;
    }

    box.innerHTML = `
      <div class="bg-white rounded-2xl shadow-sm border border-slate-200 overflow-hidden">
        <div class="px-4 py-3 border-b border-slate-100 flex items-center justify-between">
          <h3 class="font-bold text-sm text-slate-800">🕒 Tus Últimas Entradas Registradas</h3>
          <button type="button" id="btn-ver-todas-mis-entradas" class="text-xs text-emerald-700 font-bold hover:underline cursor-pointer">
            Ver historial completo →
          </button>
        </div>
        <div class="divide-y divide-slate-100">
          ${mias
            .slice(0, 8)
            .map((m) => {
              const prod = m.productos_almacen || {};
              const lote = m.inventario_lotes || {};
              const hora = new Date(m.fecha_movimiento).toLocaleTimeString(
                "es-MX",
                { hour: "2-digit", minute: "2-digit" },
              );
              return `
                <div class="px-4 py-2.5 flex items-center justify-between gap-2 text-xs">
                  <div class="min-w-0">
                    <span class="font-bold text-slate-800">${prod.nombre || m.codigo_barras}</span>
                    <span class="text-slate-400 font-mono ml-1">• Lote: ${lote.numero_lote || "N/A"}</span>
                    <span class="text-slate-400 ml-1">(${m.motivo_destino || "Entrada"})</span>
                  </div>
                  <div class="text-right whitespace-nowrap">
                    <span class="font-extrabold text-emerald-700">+${m.cantidad} ${prod.unidad_medida || ""}</span>
                    <span class="text-slate-400 ml-2">${hora}</span>
                  </div>
                </div>`;
            })
            .join("")}
        </div>
      </div>`;

    document
      .getElementById("btn-ver-todas-mis-entradas")
      ?.addEventListener("click", () => appHooks.cambiarVista("mis-entradas"));
  } catch (e) {
    console.warn("No se pudieron cargar entradas recientes:", e);
  }
}

export async function renderVistaFaltantesEntradas(container) {
  const ranchoSel = filtroFaltantesEntradasRancho || state.activeRanchId;
  const areaSel =
    filtroFaltantesEntradasArea ||
    (state.activeAreaFilter && state.activeAreaFilter !== "TODAS"
      ? state.activeAreaFilter
      : "TODAS");

  filtroFaltantesEntradasRancho = ranchoSel;
  filtroFaltantesEntradasArea = areaSel;

  const ranchoNombre = RANCH_NAMES[ranchoSel] || ranchoSel;
  const areaNombre = AREA_NAMES[areaSel] || areaSel;

  const opcionesRancho = Object.entries(RANCH_NAMES)
    .map(
      ([k, nom]) =>
        `<option value="${k}" ${ranchoSel === k ? "selected" : ""}>${nom}</option>`,
    )
    .join("");

  const opcionesArea = `
    <option value="TODAS" ${areaSel === "TODAS" ? "selected" : ""}>🌐 Todas las Áreas</option>
    <option value="FARMACIA" ${areaSel === "FARMACIA" ? "selected" : ""}>💊 Farmacia Veterinaria</option>
    <option value="MANTENIMIENTO" ${areaSel === "MANTENIMIENTO" ? "selected" : ""}>🛠️ Mantenimiento</option>
    <option value="ALMACEN" ${areaSel === "ALMACEN" ? "selected" : ""}>📦 Almacén General</option>
  `;

  container.innerHTML = `<p class="text-slate-500 text-sm">Consultando faltantes por surtir en ${ranchoNombre} (${areaNombre})...</p>`;

  try {
    const { bajoStock } = await obtenerAlertasRancho(ranchoSel, areaSel);

    const htmlTarjetas = bajoStock.length
      ? bajoStock
          .map((p) => {
            const maxNum = Number(p.stock_maximo || 0);
            const pedirNum = Number(p.cantidad_pedir || 0);
            const areaProd =
              p.area || (areaSel !== "TODAS" ? areaSel : "FARMACIA");
            return `
              <div class="p-4 border border-red-200 bg-red-50/50 rounded-xl flex items-center justify-between gap-3">
                <div>
                  <div class="font-bold text-slate-900 text-sm">
                    <span class="text-[10px] font-bold px-1.5 py-0.5 rounded mr-1 ${areaProd === "ALMACEN" ? "bg-amber-100 text-amber-800" : areaProd === "MANTENIMIENTO" ? "bg-blue-100 text-blue-800" : "bg-emerald-100 text-emerald-800"}">${areaProd}</span>
                    ${p.nombre}
                  </div>
                  <div class="text-xs text-slate-500 font-mono">
                    ${p.codigo_barras} • Actual: <b>${p.stock_total}</b> / Mín: ${p.stock_minimo}${maxNum > 0 ? ` / Máx: ${maxNum}` : ""} ${p.unidad_medida}
                  </div>
                  ${
                    pedirNum > 0
                      ? `<div class="mt-1 inline-block text-xs font-extrabold text-emerald-800 bg-emerald-100 px-2 py-0.5 rounded-md">
                          Sugerido a surtir: ${pedirNum} ${p.unidad_medida}
                        </div>`
                      : ""
                  }
                </div>
                <button type="button" data-code="${p.codigo_barras}" data-rancho="${ranchoSel}" data-area="${areaProd}" data-sugerido="${pedirNum > 0 ? pedirNum : ""}"
                  class="btn-surtir-faltante bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold px-3.5 py-2.5 rounded-xl cursor-pointer whitespace-nowrap">
                  + Dar Entrada
                </button>
              </div>`;
          })
          .join("")
      : `<div class="bg-white p-6 rounded-2xl border border-dashed border-slate-300 text-center text-sm text-slate-400">No hay productos por debajo del stock mínimo en ${ranchoNombre} (${areaNombre}).</div>`;

    container.innerHTML = `
      <div class="bg-white p-5 rounded-2xl shadow-sm border border-slate-200 space-y-4">
        <div class="flex flex-col lg:flex-row lg:items-center justify-between gap-3 border-b border-slate-100 pb-3">
          <div>
            <h2 class="font-bold text-lg text-slate-800">🚨 Faltantes por Surtir — ${ranchoNombre}</h2>
            <p class="text-xs text-slate-500">${areaNombre} • Filtra por rancho o área, descarga el pedido en Excel o registra su entrada.</p>
          </div>
          <div class="flex flex-wrap items-center gap-2">
            <select id="filtro-faltantes-ent-rancho" class="rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-bold text-slate-800">
              ${opcionesRancho}
            </select>
            <select id="filtro-faltantes-ent-area" class="rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-bold text-slate-800">
              ${opcionesArea}
            </select>
            ${
              bajoStock.length
                ? `<button type="button" id="btn-excel-faltantes-entradas"
                    class="inline-flex items-center justify-center gap-1.5 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold px-3.5 py-2 rounded-xl cursor-pointer">
                    📊 Excel Pedido (${bajoStock.length})
                  </button>`
                : ""
            }
          </div>
        </div>
        <div class="grid grid-cols-1 md:grid-cols-2 gap-3">${htmlTarjetas}</div>
      </div>`;

    document
      .getElementById("btn-excel-faltantes-entradas")
      ?.addEventListener("click", () => {
        exportarExcelFaltantesCompras({
          bajoStock,
          ranchoNombre,
          areaNombre,
          ranchoCode: ranchoSel,
        });
      });

    document
      .getElementById("filtro-faltantes-ent-rancho")
      ?.addEventListener("change", (e) => {
        filtroFaltantesEntradasRancho = e.target.value;
        renderVistaFaltantesEntradas(container);
      });

    document
      .getElementById("filtro-faltantes-ent-area")
      ?.addEventListener("change", (e) => {
        filtroFaltantesEntradasArea = e.target.value;
        renderVistaFaltantesEntradas(container);
      });

    container.querySelectorAll(".btn-surtir-faltante").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const cod = btn.dataset.code;
        const ranchoDestino = btn.dataset.rancho || ranchoSel;
        const areaDestino = btn.dataset.area || "FARMACIA";
        const sug = btn.dataset.sugerido;

        state.activeRanchId = ranchoDestino;
        if (areaSel !== "TODAS") {
          state.activeAreaFilter = areaSel;
        }
        appHooks.actualizarBadgesCabecera();

        const prod = await buscarProductoPorCodigo(
          cod,
          ranchoDestino,
          "TODAS",
        );
        state.activeView = "entradas-lector";
        renderVistaEntradasLector(container, cod, prod, sug);

        const selAreaLector = document.getElementById("ent-area-selector");
        if (selAreaLector && areaDestino) {
          selAreaLector.value = areaDestino;
        }
      });
    });
  } catch (err) {
    container.innerHTML = `<div class="bg-red-50 text-red-600 p-4 rounded-xl text-sm">Error: ${err.message}</div>`;
  }
}

export async function renderVistaMisEntradas(container) {
  container.innerHTML = `<p class="text-slate-500 text-sm">Cargando tus entradas registradas...</p>`;
  const ranchoNombre = RANCH_NAMES[state.activeRanchId] || state.activeRanchId;

  try {
    const movs = await obtenerHistorialKardex(
      state.activeRanchId,
      200,
      state.activeAreaFilter,
    );
    const mias = (movs || []).filter(
      (m) =>
        m.tipo_movimiento === "ENTRADA" &&
        m.id_usuario === state.currentUser.id_usuario,
    );

    const filas = mias
      .map((m) => {
        const prod = m.productos_almacen || {};
        const lote = m.inventario_lotes || {};
        const fechaFmt = new Date(m.fecha_movimiento).toLocaleString("es-MX", {
          day: "2-digit",
          month: "2-digit",
          year: "2-digit",
          hour: "2-digit",
          minute: "2-digit",
        });
        return `
          <tr class="border-b border-slate-100 hover:bg-slate-50 text-xs">
            <td class="py-3 px-4 whitespace-nowrap text-slate-500">${fechaFmt}</td>
            <td class="py-3 px-4 font-mono">${m.codigo_barras}</td>
            <td class="py-3 px-4 font-semibold text-slate-800">${prod.nombre || m.codigo_barras}</td>
            <td class="py-3 px-4">${lote.numero_lote || "N/A"}</td>
            <td class="py-3 px-4 font-bold text-emerald-700">+${m.cantidad} ${prod.unidad_medida || ""}</td>
            <td class="py-3 px-4 text-slate-600">${m.motivo_destino || "-"}</td>
          </tr>`;
      })
      .join("");

    container.innerHTML = `
      <div class="bg-white rounded-2xl shadow-sm border border-slate-200 overflow-hidden">
        <div class="p-4 border-b border-slate-100 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h2 class="font-bold text-slate-800">📋 Mis Entradas Registradas — ${ranchoNombre}</h2>
            <span class="text-xs text-slate-500">Usuario: <b>${state.currentUser.nombre}</b> • ${mias.length} entrada(s)</span>
          </div>
          <input id="filtro-mis-entradas" type="text" placeholder="Buscar producto, lote o factura..."
            class="rounded-xl border border-slate-300 px-3 py-1.5 text-xs focus:border-emerald-600 focus:outline-none" />
        </div>
        <div class="overflow-x-auto">
          <table class="w-full text-left">
            <thead class="bg-slate-50 text-[11px] uppercase text-slate-500">
              <tr>
                <th class="py-3 px-4">Fecha / Hora</th>
                <th class="py-3 px-4">Código</th>
                <th class="py-3 px-4">Producto</th>
                <th class="py-3 px-4">Lote</th>
                <th class="py-3 px-4">Cantidad</th>
                <th class="py-3 px-4">Referencia / Motivo</th>
              </tr>
            </thead>
            <tbody id="tbody-mis-entradas">
              ${filas || '<tr><td colspan="6" class="p-6 text-center text-slate-400 text-sm">Aún no tienes entradas registradas aquí.</td></tr>'}
            </tbody>
          </table>
        </div>
      </div>`;

    document
      .getElementById("filtro-mis-entradas")
      .addEventListener("input", (e) => {
        const q = e.target.value.toLowerCase().trim();
        document.querySelectorAll("#tbody-mis-entradas tr").forEach((tr) => {
          tr.style.display = tr.textContent.toLowerCase().includes(q)
            ? ""
            : "none";
        });
      });
  } catch (err) {
    container.innerHTML = `<div class="bg-red-50 text-red-600 p-4 rounded-xl text-sm">Error: ${err.message}</div>`;
  }
}
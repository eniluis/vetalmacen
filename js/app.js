// js/app.js
import {
  RANCH_NAMES,
  AREA_NAMES,
  COMPRAS_WHATSAPP,
  CATEGORIAS_ALMACEN,
  AREAS_DESTINO_SALIDA,
  UNIDADES_MEDIDA,
  state,
} from "./config.js?v=14";
import * as configModule from "./config.js?v=14";
import {
  cargarRanchosActivos,
  iniciarSesionConPin,
  restaurarSesion,
  cerrarSesion,
  esRolSoloEntradas,
} from "./auth.js?v=14";
import { DualScanner } from "./scanner.js?v=14";
import {
  cargarColaOffline,
  sincronizarColaOffline,
  generarCodigoInterno,
  buscarProductoPorCodigo,
  buscarProductosPorNombre,
  registrarEntradaCompleta,
  registrarSalidaOMerma,
  registrarValeSalidaMultiple,
  registrarTraspasoEntreRanchos,
  ajustarStockLoteAdmin,
  actualizarProductoCatalogo,
  obtenerExistenciasRancho,
  obtenerHistorialKardex,
  obtenerAlertasRancho,
  obtenerMovimientosPendientes,
  marcarMovimientosExportados,
  obtenerResumenGlobalRanchos,
} from "./inventory.js?v=15";
import { mostrarToast } from "./ui.js?v=13";

let scanner = null;
const valeSalidaItems = [];
let modoPistoleoDirecto = false;
window.__pistoleoDirectoActivo = false;

// Estado de referencia de factura / proveedor para recepciones continuas
let referenciaRecepcionActual = "";

// Variables para Protocolos de Farmacia
let LISTA_PROTOCOLOS_CACHE = [];
let INSUMOS_PROTOCOLO_TEMP = [];
let CATALOGO_PROTOCOLO_MAP = new Map();
const CORRALES_PROTOCOLOS = ["HOSPITAL", "PARIDAS", "FRESCAS", "CRIANZA"];
let destinoProtocoloSeleccionado = "HOSPITAL";
let protocolosCargadosEnVale = [];
let vacasProtocoloSeleccionadas = "";
let ultimoMedicoCapturado = "";

// Variables para Kits de Vacunación y Secado (separados de protocolos)
let LISTA_VACUNAS_CACHE = [];
let INSUMOS_VACUNA_TEMP = [];
let CONSUMIBLES_VACUNA_SELECCIONADOS = [];
const CORRALES_VACUNAS = ["SECADO", "CRIANZA", "PARIDAS", "FRESCAS", "HOSPITAL"];
let destinoVacunaSeleccionado = "SECADO";
let cantidadVacasJornada = 1;
let vacunasCargadasEnVale = [];

function normalizarCodigoProtocolo(raw) {
  return String(raw || "")
    .trim()
    .toUpperCase()
    .replace(/^PROT[\s'\/_?¿-]+/, "PROT-");
}

function normalizarCodigoVacuna(raw) {
  return String(raw || "")
    .trim()
    .toUpperCase()
    .replace(/^VAC[\s'\/_?¿-]+/, "VAC-");
}

function normalizarCodigoInternoEscaneado(raw) {
  const limpio = String(raw || "")
    .trim()
    .toUpperCase();
  if (/^INT[\s'\/_?¿-]+/.test(limpio)) {
    return limpio.replace(/['\/_?¿]+/g, "-").replace(/-+/g, "-");
  }
  return limpio;
}

function getSupabaseClientProtocolos() {
  if (window.__vetSupabaseClient) return window.__vetSupabaseClient;
  if (configModule.supabase) {
    window.__vetSupabaseClient = configModule.supabase;
    return window.__vetSupabaseClient;
  }
  if (state.supabase) {
    window.__vetSupabaseClient = state.supabase;
    return window.__vetSupabaseClient;
  }
  const url =
    configModule.SUPABASE_URL || state.supabaseUrl || window.SUPABASE_URL;
  const key =
    configModule.SUPABASE_ANON_KEY ||
    configModule.SUPABASE_KEY ||
    state.supabaseKey ||
    window.SUPABASE_ANON_KEY;
  if (
    url &&
    key &&
    window.supabase &&
    typeof window.supabase.createClient === "function"
  ) {
    window.__vetSupabaseClient = window.supabase.createClient(url, key);
    return window.__vetSupabaseClient;
  }
  return null;
}

document.addEventListener("DOMContentLoaded", async () => {
  cargarColaOffline();
  configurarListenersRed();
  await inicializarLogin();

  const sesion = restaurarSesion();
  if (sesion) {
    mostrarApp(sesion);
    await intentarSincronizarOffline();
  }
});

function configurarListenersRed() {
  window.addEventListener("online", async () => {
    state.isOnline = true;
    await intentarSincronizarOffline();
  });

  window.addEventListener("offline", () => {
    state.isOnline = false;
    mostrarToast("Modo sin conexión activado", "warning");
  });
}

async function intentarSincronizarOffline() {
  const subidos = await sincronizarColaOffline();
  if (subidos > 0) {
    mostrarToast(
      `Se sincronizaron ${subidos} movimiento(s) pendientes.`,
      "success",
    );
    await actualizarContadorAlertas();
    if (state.activeView === "existencias")
      renderVistaExistencias(document.getElementById("view-container"));
    if (state.activeView === "sincronizacion")
      renderVistaSincronizacion(document.getElementById("view-container"));
    if (state.activeView === "mis-entradas")
      renderVistaMisEntradas(document.getElementById("view-container"));
  }
}

async function inicializarLogin() {
  const selectRancho = document.getElementById("select-rancho");
  const formLogin = document.getElementById("login-form");
  const errorBox = document.getElementById("login-error");

  const ranchos = await cargarRanchosActivos();
  selectRancho.innerHTML = ranchos
    .map(
      (r) =>
        `<option value="${r.id_rancho}">${RANCH_NAMES[r.id_rancho] || r.nombre}</option>`,
    )
    .join("");

  formLogin.addEventListener("submit", async (e) => {
    e.preventDefault();
    errorBox.classList.add("hidden");
    const idRancho = selectRancho.value;
    const pin = document.getElementById("input-pin").value;

    try {
      const sesion = await iniciarSesionConPin(idRancho, pin);
      mostrarApp(sesion);
    } catch (err) {
      errorBox.textContent = err.message;
      errorBox.classList.remove("hidden");
    }
  });
}

function actualizarBadgesCabecera() {
  const nombreRancho = RANCH_NAMES[state.activeRanchId] || state.activeRanchId;
  const etiquetasArea = {
    FARMACIA: "💊 Farmacia",
    ALMACEN: "📦 Almacén",
    MANTENIMIENTO: "🛠️ Mantenimiento",
    TODAS: "🌐 Todas las Áreas",
  };
  const etiquetaArea =
    etiquetasArea[state.activeAreaFilter] || state.activeAreaFilter;

  document.getElementById("pc-rancho-badge").textContent =
    `${nombreRancho} • ${etiquetaArea}`;
  document.getElementById("mob-rancho-badge").textContent =
    `${nombreRancho} • ${etiquetaArea}`;
}

async function mostrarApp(sesion) {
  document.getElementById("login-screen").classList.add("hidden");
  document.getElementById("app-shell").classList.remove("hidden");

  actualizarBadgesCabecera();
  document.getElementById("pc-user-name").textContent = sesion.nombre;
  document.getElementById("mob-user-name").textContent = sesion.nombre;

 const soloEntradas = esRolSoloEntradas(sesion.rol);
  const esAdmin = String(sesion.rol || "").trim().toUpperCase() === "ADMIN";

  if (soloEntradas) {
    document
      .querySelectorAll(".entradas-hide")
      .forEach((el) => el.classList.add("hidden"));
    document
      .querySelectorAll(".entradas-only")
      .forEach((el) => el.classList.remove("hidden"));
  } else {
    document
      .querySelectorAll(".entradas-only")
      .forEach((el) => el.classList.add("hidden"));
    document
      .querySelectorAll(".entradas-hide")
      .forEach((el) => el.classList.remove("hidden"));
  }

  // Asegurar que .admin-only SOLO sea visible si el rol es ADMIN
  document.querySelectorAll(".admin-only").forEach((el) => {
    el.classList.toggle("hidden", !esAdmin);
  });

  const selectorAreaAdmin = document.getElementById("admin-area-switcher");
  if (selectorAreaAdmin) {
    selectorAreaAdmin.classList.toggle("hidden", !esAdmin);
    if (esAdmin) {
      const selectArea = document.getElementById("select-admin-area");
      selectArea.value = state.activeAreaFilter;
      selectArea.onchange = async () => {
        state.activeAreaFilter = selectArea.value;
        state.selectedProduct = null;
        actualizarBadgesCabecera();
        await actualizarContadorAlertas();
        cambiarVista(state.activeView);
      };
    }
  }

  if (sesion.rol === "ADMIN") {
    document
      .querySelectorAll(".admin-only")
      .forEach((el) => el.classList.remove("hidden"));
    const selectorAreaAdmin = document.getElementById("admin-area-switcher");
    if (selectorAreaAdmin) {
      selectorAreaAdmin.classList.remove("hidden");
      const selectArea = document.getElementById("select-admin-area");
      selectArea.value = state.activeAreaFilter;
      selectArea.onchange = async () => {
        state.activeAreaFilter = selectArea.value;
        state.selectedProduct = null;
        actualizarBadgesCabecera();
        await actualizarContadorAlertas();
        cambiarVista(state.activeView);
      };
    }
  }

  const handleLogout = async () => {
    if (scanner) {
      await scanner.stopCamera();
      scanner.disableUsbScanner();
    }
    cerrarSesion();
    location.reload();
  };
  document.getElementById("btn-logout-pc").onclick = handleLogout;
  document.getElementById("btn-logout-mob").onclick = handleLogout;

  document.querySelectorAll(".nav-btn").forEach((btn) => {
    btn.addEventListener("click", () => cambiarVista(btn.dataset.view));
  });

  scanner = new DualScanner((codigo, source) =>
    procesarCodigoEscaneado(codigo, source),
  );
  scanner.enableUsbScanner();

  await actualizarContadorAlertas();
  cambiarVista(soloEntradas ? "entradas-lector" : "escaner");
}

async function actualizarContadorAlertas() {
  try {
    const { bajoStock, caducidades } = await obtenerAlertasRancho(
      state.activeRanchId,
      state.activeAreaFilter,
    );
    const total = bajoStock.length + caducidades.length;

    ["badge-alertas-pc", "badge-alertas-mob"].forEach((id) => {
      const el = document.getElementById(id);
      if (!el) return;
      if (total > 0) {
        el.textContent = total;
        el.classList.remove("hidden");
      } else {
        el.classList.add("hidden");
      }
    });

    ["badge-faltantes-entradas-pc", "badge-faltantes-entradas-mob"].forEach(
      (id) => {
        const el = document.getElementById(id);
        if (!el) return;
        if (bajoStock.length > 0) {
          el.textContent = bajoStock.length;
          el.classList.remove("hidden");
        } else {
          el.classList.add("hidden");
        }
      },
    );
  } catch (e) {
    console.warn("No se pudo actualizar contador de alertas:", e);
  }
}

async function cambiarVista(vista) {
  state.activeView = vista;
  window.__conteoRapidoActivo = false;

  document.querySelectorAll(".nav-btn").forEach((btn) => {
    const activo = btn.dataset.view === vista;
    btn.classList.toggle("text-emerald-600", activo);
    btn.classList.toggle("font-semibold", activo);
  });

  const esVistaConCamara = vista === "escaner" || vista === "entradas-lector";
  if (!esVistaConCamara && scanner) {
    await scanner.stopCamera();
  }

  const container = document.getElementById("view-container");
  if (vista === "entradas-lector") renderVistaEntradasLector(container);
  if (vista === "entradas-faltantes") renderVistaFaltantesEntradas(container);
  if (vista === "mis-entradas") renderVistaMisEntradas(container);
  if (vista === "escaner") renderVistaEscaner(container);
  if (vista === "historial-protocolos")
    renderVistaProtocolosAplicados(container);
  if (vista === "historial-vacunas") renderVistaVacunasAplicadas(container);
  if (vista === "existencias") renderVistaExistencias(container);
  if (vista === "catalogo") renderFormularioAltaOEntrada(container, "");
  if (vista === "kardex") renderVistaKardex(container);
  if (vista === "alertas") renderVistaAlertas(container);
  if (vista === "sincronizacion") renderVistaSincronizacion(container);
  if (vista === "global" && state.currentUser.rol === "ADMIN")
    renderVistaGlobalAdmin(container);
}

// ============================================================================
// VISTAS DEDICADAS ROL ENTRADAS (LECTOR NUEVO EN ALMACÉN, FALTANTES Y MIS REGISTROS)
// ============================================================================
function construirMotivoEntrada() {
  const ref = (referenciaRecepcionActual || "").trim();
  return ref ? `Entrada por escaneo | ${ref}` : "Entrada por escaneo";
}

async function renderVistaEntradasLector(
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
      <div class="bg-white p-5 rounded-2xl shadow-sm border border-slate-200 space-y-4">
        <div class="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3">
          <div>
            <h2 class="font-bold text-lg text-slate-900">📥 Recepción y Lector de Entradas</h2>
            <p class="text-xs text-slate-500">Escanea productos: si el código es <b>nuevo en el almacén</b>, podrás darlo de alta e imprimir su etiqueta al instante.</p>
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
            <label class="block text-[11px] font-bold text-emerald-950 uppercase mb-1">🧾 Factura / Remisión / Proveedor (Opcional)</label>
            <input id="ent-referencia-doc" type="text" value="${referenciaRecepcionActual}" placeholder="Ej. Fact. 4820 - Proveedor"
              class="w-full rounded-xl border border-emerald-300 bg-white px-3 py-2 text-xs font-semibold text-slate-800" />
          </div>
        </div>

        <div id="reader-entradas" class="hidden w-full max-w-md mx-auto overflow-hidden rounded-xl bg-slate-900"></div>

        <form id="form-lector-entradas" class="flex flex-col sm:flex-row gap-2">
          <input id="input-lector-entradas" type="text" value="${codigoInicial}"
            placeholder="Escanea código de barras con pistola láser o escribe código/nombre..."
            class="flex-1 rounded-xl border-2 border-emerald-500 bg-white px-3.5 py-2.5 text-sm font-mono font-semibold focus:outline-none" />
          <button type="submit" class="bg-slate-900 hover:bg-emerald-700 text-white px-5 py-2.5 rounded-xl text-sm font-bold cursor-pointer">
            Consultar Código
          </button>
        </form>
        <div id="sugerencias-lector-entradas" class="space-y-1"></div>
      </div>

      <div id="panel-formulario-entrada-rol"></div>

      <div id="panel-ultimas-entradas-turno"></div>
    </div>
  `;

  document
    .getElementById("ent-rancho-selector")
    .addEventListener("change", async (e) => {
      state.activeRanchId = e.target.value;
      actualizarBadgesCabecera();
      await actualizarContadorAlertas();
      cargarUltimasEntradasTurno();
    });

  document
    .getElementById("ent-area-selector")
    .addEventListener("change", async (e) => {
      state.activeAreaFilter = e.target.value;
      actualizarBadgesCabecera();
      await actualizarContadorAlertas();
      cargarUltimasEntradasTurno();
    });

  document
    .getElementById("ent-referencia-doc")
    .addEventListener("input", (e) => {
      referenciaRecepcionActual = e.target.value;
    });

  const btnCamEnt = document.getElementById("btn-toggle-cam-entradas");
  btnCamEnt.addEventListener("click", async () => {
    const readerBox = document.getElementById("reader-entradas");
    if (scanner.isCameraRunning) {
      await scanner.stopCamera();
      readerBox.classList.add("hidden");
      btnCamEnt.textContent = "📷 Activar Cámara";
      btnCamEnt.classList.replace("bg-red-600", "bg-emerald-600");
    } else {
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
    document.getElementById("panel-formulario-entrada-rol").innerHTML = `
      <div class="bg-white p-6 rounded-2xl border border-dashed border-slate-300 text-center text-sm text-slate-400">
        Pistolea un código o selecciona un producto de <b>🚨 Faltantes por Surtir</b> para registrar la entrada.
      </div>`;
  }

  setTimeout(() => {
    const inp = document.getElementById("input-lector-entradas");
    if (inp && !codigoInicial && !productoPrellenado) inp.focus();
  }, 120);

  await cargarUltimasEntradasTurno();
}

async function evaluarCodigoParaEntrada(codigoRaw, source = "MANUAL") {
  const codigoNormalizado = normalizarCodigoInternoEscaneado(codigoRaw);
  const inputLector = document.getElementById("input-lector-entradas");
  if (inputLector) inputLector.value = codigoNormalizado;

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
          await actualizarContadorAlertas();
          renderVistaEntradasLector(container);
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
      ?.addEventListener("click", () => cambiarVista("mis-entradas"));
  } catch (e) {
    console.warn("No se pudieron cargar entradas recientes:", e);
  }
}

let filtroFaltantesEntradasRancho = null;
let filtroFaltantesEntradasArea = null;

async function renderVistaFaltantesEntradas(container) {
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
        actualizarBadgesCabecera();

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

async function renderVistaMisEntradas(container) {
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

// ============================================================================
// UTILIDADES: ETIQUETA CODE128 (NEXTEP 80MM), MONEDA Y EXPORTACIÓN EXCEL (.XLSX)
// ============================================================================
function imprimirEtiquetaCodigo(codigo, nombreProducto, subtexto = "") {
  if (!window.JsBarcode) {
    mostrarToast("Librería de códigos de barra aún cargando.", "warning");
    return;
  }

  const tempSvg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  try {
    window.JsBarcode(tempSvg, codigo, {
      format: "CODE128",
      width: 1.8,
      height: 38,
      displayValue: true,
      fontSize: 12,
      fontOptions: "bold",
      margin: 0,
      background: "#ffffff",
      lineColor: "#000000",
    });
  } catch {
    mostrarToast("Código no compatible para etiqueta de barras.", "error");
    return;
  }

  tempSvg.setAttribute("shape-rendering", "crispEdges");
  tempSvg.style.width = "54mm";
  tempSvg.style.maxWidth = "100%";
  tempSvg.style.height = "auto";

  const win = window.open("", "_blank", "width=340,height=260");
  win.document.write(`
    <!doctype html>
    <html>
    <head>
      <meta charset="UTF-8" />
      <title></title>
      <style>
        @page {
          size: 80mm 40mm portrait;
          margin: 0mm;
        }
        * {
          box-sizing: border-box;
          margin: 0;
          padding: 0;
        }
        html, body {
          width: 80mm;
          height: 40mm;
          overflow: hidden;
          background: #fff;
          color: #000;
          font-family: Arial, Helvetica, sans-serif;
          display: flex;
          align-items: center;
          justify-content: center;
          text-align: center;
          padding: 2mm 4mm;
          -webkit-print-color-adjust: exact;
          print-color-adjust: exact;
        }
        .caja {
          width: 72mm;
          margin: 0 auto;
          text-align: center;
        }
        .titulo {
          font-weight: 800;
          font-size: 11px;
          line-height: 1.1;
          margin-bottom: 1mm;
          white-space: nowrap;
          overflow: hidden;
          text-overflow: ellipsis;
        }
        .sub {
          font-size: 8.5px;
          font-weight: 600;
          line-height: 1.1;
          margin-bottom: 1.5mm;
          white-space: nowrap;
          overflow: hidden;
          text-overflow: ellipsis;
        }
        svg {
          display: block;
          margin: 0 auto;
          shape-rendering: crispEdges;
        }
      </style>
    </head>
    <body>
      <div class="caja">
        <div class="titulo">${nombreProducto || "VetAlmacén"}</div>
        ${subtexto ? `<div class="sub">${subtexto}</div>` : ""}
        ${tempSvg.outerHTML}
      </div>
      <script>
        window.onload = () => {
          setTimeout(() => {
            window.print();
            window.close();
          }, 150);
        };
      <\/script>
    </body>
    </html>
  `);
  win.document.close();
}

function formatoMoneda(val) {
  return Number(val || 0).toLocaleString("es-MX", {
    style: "currency",
    currency: "MXN",
  });
}

function descargarExcelEstilizado({ nombreArchivo, hojas }) {
  if (!window.XLSX) {
    mostrarToast(
      "La librería de Excel aún está cargando, intenta de nuevo.",
      "warning",
    );
    return;
  }

  const wb = window.XLSX.utils.book_new();

  const estiloTitulo = {
    font: { bold: true, sz: 14, color: { rgb: "FFFFFF" } },
    fill: { fgColor: { rgb: "0F172A" } },
    alignment: { vertical: "center", horizontal: "left" },
  };

  const estiloSubtitulo = {
    font: { italic: true, sz: 10, color: { rgb: "334155" } },
    fill: { fgColor: { rgb: "F1F5F9" } },
    alignment: { vertical: "center", horizontal: "left" },
  };

  const estiloHeader = {
    font: { bold: true, sz: 11, color: { rgb: "FFFFFF" } },
    fill: { fgColor: { rgb: "059669" } },
    alignment: { vertical: "center", horizontal: "center", wrapText: true },
    border: {
      top: { style: "thin", color: { rgb: "047857" } },
      bottom: { style: "medium", color: { rgb: "047857" } },
      left: { style: "thin", color: { rgb: "047857" } },
      right: { style: "thin", color: { rgb: "047857" } },
    },
  };

  for (const hoja of hojas) {
    const wsData = [];
    let filaInicioTabla = 0;

    if (hoja.titulo) {
      wsData.push([hoja.titulo]);
      wsData.push([
        hoja.subtitulo ||
          `Generado por VetAlmacén • ${new Date().toLocaleDateString("es-MX")}`,
      ]);
      wsData.push([]);
      filaInicioTabla = 3;
    }

    wsData.push(hoja.encabezados);
    for (const fila of hoja.filas) {
      wsData.push(fila);
    }

    const ws = window.XLSX.utils.aoa_to_sheet(wsData);
    const totalCols = hoja.encabezados.length;

    if (hoja.titulo) {
      ws["!merges"] = [
        { s: { r: 0, c: 0 }, e: { r: 0, c: totalCols - 1 } },
        { s: { r: 1, c: 0 }, e: { r: 1, c: totalCols - 1 } },
      ];
      for (let c = 0; c < totalCols; c++) {
        const refTit = window.XLSX.utils.encode_cell({ r: 0, c });
        const refSub = window.XLSX.utils.encode_cell({ r: 1, c });
        if (ws[refTit]) ws[refTit].s = estiloTitulo;
        if (ws[refSub]) ws[refSub].s = estiloSubtitulo;
      }
    }

    for (let c = 0; c < totalCols; c++) {
      const ref = window.XLSX.utils.encode_cell({ r: filaInicioTabla, c });
      if (ws[ref]) ws[ref].s = estiloHeader;
    }

    for (let r = filaInicioTabla + 1; r < wsData.length; r++) {
      const esPar = (r - filaInicioTabla) % 2 === 0;
      for (let c = 0; c < totalCols; c++) {
        const ref = window.XLSX.utils.encode_cell({ r, c });
        if (!ws[ref]) ws[ref] = { t: "s", v: "" };

        ws[ref].s = {
          font: { sz: 10, color: { rgb: "1E293B" } },
          fill: { fgColor: { rgb: esPar ? "F8FAFC" : "FFFFFF" } },
          alignment: {
            vertical: "center",
            horizontal: typeof wsData[r][c] === "number" ? "right" : "left",
          },
          border: {
            top: { style: "thin", color: { rgb: "E2E8F0" } },
            bottom: { style: "thin", color: { rgb: "E2E8F0" } },
            left: { style: "thin", color: { rgb: "E2E8F0" } },
            right: { style: "thin", color: { rgb: "E2E8F0" } },
          },
        };

        if (
          hoja.formatosMoneda &&
          hoja.formatosMoneda.includes(c) &&
          typeof wsData[r][c] === "number"
        ) {
          ws[ref].z = "$#,##0.00";
        }
      }
    }

    ws["!cols"] = hoja.encabezados.map((h, idx) => {
      const maxLen = Math.max(
        String(h).length + 4,
        ...hoja.filas.map((f) => String(f[idx] ?? "").length + 3),
      );
      return { wch: Math.min(42, Math.max(12, maxLen)) };
    });

    ws["!rows"] = [];
    if (hoja.titulo) {
      ws["!rows"][0] = { hpt: 28 };
      ws["!rows"][1] = { hpt: 20 };
      ws["!rows"][filaInicioTabla] = { hpt: 26 };
    } else {
      ws["!rows"][0] = { hpt: 26 };
    }

    window.XLSX.utils.book_append_sheet(wb, ws, hoja.nombreHoja || "Datos");
  }

  window.XLSX.writeFile(wb, nombreArchivo);
}

function exportarExcelFaltantesCompras({
  bajoStock,
  ranchoNombre,
  areaNombre,
  ranchoCode,
}) {
  if (!window.XLSX) {
    mostrarToast(
      "La librería de Excel aún está cargando, intenta de nuevo.",
      "warning",
    );
    return;
  }
  if (!bajoStock || !bajoStock.length) {
    mostrarToast("No hay productos faltantes para exportar.", "info");
    return;
  }

  const wb = window.XLSX.utils.book_new();
  const fechaStr = new Date().toLocaleString("es-MX", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });

  const encabezados = [
    "#",
    "Área",
    "Código",
    "Producto",
    "Principio Activo / Detalle",
    "Unidad",
    "Existencia Actual",
    "Stock Mínimo",
    "Stock Máximo",
    "CANTIDAD A PEDIR",
    "Costo Unit. Est.",
    "Importe Est.",
  ];

  let totalUnidadesPedir = 0;
  let totalImporteEstimado = 0;

  const filasDatos = bajoStock.map((p, idx) => {
    const actual = Number(p.stock_total || 0);
    const min = Number(p.stock_minimo || 0);
    const max = Number(p.stock_maximo || 0);
    const pedir =
      Number(p.cantidad_pedir || 0) > 0
        ? Number(p.cantidad_pedir)
        : max > 0
          ? Math.max(0, Number((max - actual).toFixed(3)))
          : Math.max(1, Number((min - actual).toFixed(3)));

    const costo = Number(p.costo_unitario || 0);
    const importe = Number((pedir * costo).toFixed(2));

    totalUnidadesPedir += pedir;
    totalImporteEstimado += importe;

    return [
      idx + 1,
      p.area || "FARMACIA",
      p.codigo_barras || "",
      p.nombre || "",
      p.principio_activo || "-",
      p.unidad_medida || "Pieza",
      actual,
      min,
      max > 0 ? max : "-",
      pedir,
      costo > 0 ? costo : 0,
      importe > 0 ? importe : 0,
    ];
  });

  const wsData = [
    [`ORDEN DE REPOSICIÓN Y FALTANTES — ${ranchoNombre.toUpperCase()}`],
    [
      `Área: ${areaNombre}  •  Fecha: ${fechaStr}  •  Solicita: ${state.currentUser?.nombre || "Almacén"}`,
    ],
    [],
    encabezados,
    ...filasDatos,
    [
      "",
      "",
      "",
      `TOTAL PARTIDAS A ENCARGAR: ${bajoStock.length}`,
      "",
      "",
      "",
      "",
      "",
      Number(totalUnidadesPedir.toFixed(2)),
      "",
      Number(totalImporteEstimado.toFixed(2)),
    ],
  ];

  const ws = window.XLSX.utils.aoa_to_sheet(wsData);
  const totalCols = encabezados.length;
  const filaHeader = 3;
  const filaTotales = wsData.length - 1;

  ws["!merges"] = [
    { s: { r: 0, c: 0 }, e: { r: 0, c: totalCols - 1 } },
    { s: { r: 1, c: 0 }, e: { r: 1, c: totalCols - 1 } },
  ];

  for (let c = 0; c < totalCols; c++) {
    const refTit = window.XLSX.utils.encode_cell({ r: 0, c });
    const refSub = window.XLSX.utils.encode_cell({ r: 1, c });
    if (ws[refTit]) {
      ws[refTit].s = {
        font: { bold: true, sz: 14, color: { rgb: "FFFFFF" } },
        fill: { fgColor: { rgb: "064E3B" } },
        alignment: { vertical: "center", horizontal: "left" },
      };
    }
    if (ws[refSub]) {
      ws[refSub].s = {
        font: { italic: true, sz: 10, color: { rgb: "065F46" } },
        fill: { fgColor: { rgb: "ECFDF5" } },
        alignment: { vertical: "center", horizontal: "left" },
      };
    }
  }

  for (let c = 0; c < totalCols; c++) {
    const ref = window.XLSX.utils.encode_cell({ r: filaHeader, c });
    if (ws[ref]) {
      ws[ref].s = {
        font: { bold: true, sz: 10, color: { rgb: "FFFFFF" } },
        fill: { fgColor: { rgb: c === 9 ? "047857" : "0F172A" } },
        alignment: { vertical: "center", horizontal: "center", wrapText: true },
        border: {
          top: { style: "thin", color: { rgb: "0F172A" } },
          bottom: { style: "medium", color: { rgb: "059669" } },
          left: { style: "thin", color: { rgb: "334155" } },
          right: { style: "thin", color: { rgb: "334155" } },
        },
      };
    }
  }

  for (let r = filaHeader + 1; r < filaTotales; r++) {
    const esPar = (r - filaHeader) % 2 === 0;
    const stockActual = Number(wsData[r][6] || 0);
    const agotado = stockActual <= 0;

    for (let c = 0; c < totalCols; c++) {
      const ref = window.XLSX.utils.encode_cell({ r, c });
      if (!ws[ref]) ws[ref] = { t: "s", v: "" };

      const esColumnaPedir = c === 9;
      const esColumnaActual = c === 6;
      const esNumero = typeof wsData[r][c] === "number";

      ws[ref].s = {
        font: {
          sz: 10,
          bold: esColumnaPedir || (esColumnaActual && agotado),
          color: {
            rgb: esColumnaPedir
              ? "065F46"
              : esColumnaActual && agotado
                ? "B91C1C"
                : "1E293B",
          },
        },
        fill: {
          fgColor: {
            rgb: esColumnaPedir
              ? "D1FAE5"
              : esColumnaActual && agotado
                ? "FEE2E2"
                : esPar
                  ? "F8FAFC"
                  : "FFFFFF",
          },
        },
        alignment: {
          vertical: "center",
          horizontal:
            c === 0 || c === 1 || c === 5
              ? "center"
              : esNumero
                ? "right"
                : "left",
        },
        border: {
          top: { style: "thin", color: { rgb: "E2E8F0" } },
          bottom: { style: "thin", color: { rgb: "E2E8F0" } },
          left: { style: "thin", color: { rgb: "E2E8F0" } },
          right: { style: "thin", color: { rgb: "E2E8F0" } },
        },
      };

      if ((c === 10 || c === 11) && typeof wsData[r][c] === "number") {
        ws[ref].z = "$#,##0.00";
      }
    }
  }

  for (let c = 0; c < totalCols; c++) {
    const ref = window.XLSX.utils.encode_cell({ r: filaTotales, c });
    if (!ws[ref]) ws[ref] = { t: "s", v: "" };
    ws[ref].s = {
      font: { bold: true, sz: 11, color: { rgb: "0F172A" } },
      fill: { fgColor: { rgb: "E2E8F0" } },
      alignment: {
        vertical: "center",
        horizontal: typeof wsData[filaTotales][c] === "number" ? "right" : "left",
      },
      border: {
        top: { style: "medium", color: { rgb: "0F172A" } },
        bottom: { style: "double", color: { rgb: "0F172A" } },
      },
    };
    if (c === 11) {
      ws[ref].z = "$#,##0.00";
    }
  }

  ws["!cols"] = [
    { wch: 5 },
    { wch: 15 },
    { wch: 16 },
    { wch: 36 },
    { wch: 28 },
    { wch: 16 },
    { wch: 16 },
    { wch: 14 },
    { wch: 14 },
    { wch: 18 },
    { wch: 15 },
    { wch: 16 },
  ];

  ws["!rows"] = [];
  ws["!rows"][0] = { hpt: 30 };
  ws["!rows"][1] = { hpt: 20 };
  ws["!rows"][filaHeader] = { hpt: 28 };
  ws["!rows"][filaTotales] = { hpt: 24 };

  window.XLSX.utils.book_append_sheet(wb, ws, "Orden_Reorden");
  const fechaArchivo = new Date().toISOString().slice(0, 10);
  window.XLSX.writeFile(
    wb,
    `Pedido_Faltantes_${ranchoCode}_${fechaArchivo}.xlsx`,
  );
  mostrarToast(
    `Excel generado con ${bajoStock.length} productos a encargar.`,
    "success",
  );
}

// ============================================================================
// VISTA 1: ESCÁNER, VALE DE SALIDA MÚLTIPLE, PISTOLEO DIRECTO Y TRASPASOS
// ============================================================================
function agregarItemAlCarritoInterno(producto, loteObj, cantidadVal) {
  const loteId = Number(loteObj.id_lote_interno);
  const stockLote = Number(loteObj.existencia_actual || 0);
  const idxExistente = valeSalidaItems.findIndex(
    (it) =>
      it.codigo_barras === producto.codigo_barras &&
      Number(it.id_lote_interno) === loteId,
  );
  const yaEnVale =
    idxExistente >= 0 ? Number(valeSalidaItems[idxExistente].cantidad) : 0;

  if (yaEnVale + cantidadVal > stockLote) {
    mostrarToast(
      `Stock insuficiente en ese lote (Disp: ${stockLote}, ya en vale: ${yaEnVale}).`,
      "error",
    );
    return false;
  }

  if (idxExistente >= 0) {
    valeSalidaItems[idxExistente].cantidad = Number(
      (valeSalidaItems[idxExistente].cantidad + cantidadVal).toFixed(3),
    );
  } else {
    valeSalidaItems.push({
      codigo_barras: producto.codigo_barras,
      nombre: producto.nombre,
      area: producto.area || state.activeAreaFilter,
      unidad_medida: producto.unidad_medida,
      id_lote_interno: loteId,
      numero_lote: loteObj.numero_lote,
      existencia_actual: stockLote,
      cantidad: cantidadVal,
    });
  }

  renderCarritoValeSalida();
  return true;
}

function renderCarritoValeSalida() {
  const box = document.getElementById("vale-carrito-container");
  if (!box) return;

  if (!valeSalidaItems.length) {
    protocolosCargadosEnVale = [];
    vacunasCargadasEnVale = [];
    vacasProtocoloSeleccionadas = "";
    const inpModalVacas = document.getElementById("protocolo-vacas-input");
    if (inpModalVacas) inpModalVacas.value = "";

    box.innerHTML = `
      <div class="bg-white p-5 rounded-2xl border border-dashed border-slate-300 text-center text-sm text-slate-400">
        🛒 <b>Vale de salida vacío:</b> Escanea un producto, protocolo (<code>PROT-XXX</code>) o kit de vacunas (<code>VAC-XXX</code>), o usa los botones <b>💉 Protocolos</b> / <b>🐄 Vacunación</b>.
      </div>`;
    return;
  }

  const esValeDeVacunas = vacunasCargadasEnVale.length > 0;
  const esValeDeProtocolos =
    !esValeDeVacunas && protocolosCargadosEnVale.length > 0;

  const listaDestinos = esValeDeVacunas
    ? CORRALES_VACUNAS
    : esValeDeProtocolos
      ? CORRALES_PROTOCOLOS
      : AREAS_DESTINO_SALIDA;

  const destinoActivo = esValeDeVacunas
    ? destinoVacunaSeleccionado
    : destinoProtocoloSeleccionado;

  const opcionesDestino = listaDestinos
    .map(
      (a) =>
        `<option value="${a}" ${(esValeDeVacunas || esValeDeProtocolos) && a === destinoActivo ? "selected" : ""}>${a}</option>`,
    )
    .join("");

  const badgeProtocolos = esValeDeVacunas
    ? `<span class="text-xs bg-teal-100 text-teal-950 px-2.5 py-0.5 rounded-full font-bold ml-2">🐄 ${vacunasCargadasEnVale.join(" + ")}</span>`
    : esValeDeProtocolos
      ? `<span class="text-xs bg-indigo-100 text-indigo-900 px-2.5 py-0.5 rounded-full font-bold ml-2">💉 ${protocolosCargadosEnVale.join(" + ")}</span>`
      : "";

  const filas = valeSalidaItems
    .map(
      (item, idx) => `
      <div class="py-3 px-4 flex items-center justify-between gap-3 border-b border-slate-100 last:border-0 hover:bg-slate-50">
        <div class="min-w-0 flex-1">
          <div class="font-bold text-sm text-slate-900 truncate">${item.nombre}</div>
          <div class="text-xs text-slate-500 font-mono">
            ${item.codigo_barras} • Lote: ${item.numero_lote} • Disponible: ${item.existencia_actual}
          </div>
        </div>
        <div class="flex items-center gap-2">
          <input type="number" step="0.01" min="0.01" max="${item.existencia_actual}"
            value="${item.cantidad}" data-vale-idx="${idx}"
            class="inp-vale-cant w-24 text-right font-bold text-sm border border-slate-300 rounded-xl px-2.5 py-1.5" />
          <span class="text-xs text-slate-500 w-16 truncate">${item.unidad_medida}</span>
          <button type="button" data-vale-del="${idx}"
            class="btn-vale-del text-red-600 hover:bg-red-50 rounded-xl px-2.5 py-1.5 font-bold text-sm">✕</button>
        </div>
      </div>`,
    )
    .join("");

  const bloqueCamposDetalle = esValeDeVacunas
    ? `
      <div>
        <label class="block text-xs font-semibold text-slate-500 mb-1">
          🐄 Jornada de Vacunación en este vale (Indicador fijo)
        </label>
        <div class="w-full rounded-xl border border-teal-200 bg-teal-50/90 px-3 py-2 text-xs font-bold text-teal-950 select-none flex items-center justify-between">
          <span>Vacunación: ${vacunasCargadasEnVale.join(", ")}</span>
          <span class="text-[10px] uppercase tracking-wider text-teal-700 bg-white px-2 py-0.5 rounded border border-teal-200">Kit Vacunas</span>
        </div>
      </div>

      <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div>
          <label class="block text-xs font-bold text-teal-900 mb-1">
            🐄 Total Vacas / Lote Atendido *
          </label>
          <input id="vale-vacas" type="text" required
            placeholder="Ej. 20 vacas"
            value="${vacasProtocoloSeleccionadas || `${cantidadVacasJornada} vacas`}"
            class="w-full rounded-xl border border-teal-300 bg-white px-3 py-2.5 text-sm font-bold text-slate-900 focus:border-teal-600 focus:outline-none" />
        </div>
        <div>
          <label class="block text-xs font-bold text-slate-700 mb-1">
            🩺 Nombre del Médico *
          </label>
          <input id="vale-medico" type="text" required
            placeholder="Ej. MED ROBERTO"
            value="${ultimoMedicoCapturado}"
            class="w-full rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-sm font-semibold text-slate-900 uppercase focus:border-emerald-600 focus:outline-none" />
        </div>
      </div>
    `
    : esValeDeProtocolos
      ? `
      <div>
        <label class="block text-xs font-semibold text-slate-500 mb-1">
          💉 Protocolo(s) en este vale (Indicador fijo)
        </label>
        <div class="w-full rounded-xl border border-indigo-200 bg-indigo-50/80 px-3 py-2 text-xs font-bold text-indigo-950 select-none flex items-center justify-between">
          <span>Protocolos: ${protocolosCargadosEnVale.join(", ")}</span>
          <span class="text-[10px] uppercase tracking-wider text-indigo-600 bg-white px-2 py-0.5 rounded border border-indigo-200">Solo lectura</span>
        </div>
      </div>

      <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div>
          <label class="block text-xs font-bold text-indigo-900 mb-1">
            🐄 Número de Vaca(s) / Arete(s) *
          </label>
          <input id="vale-vacas" type="text" required
            placeholder="Ej. 4521, 8830"
            value="${vacasProtocoloSeleccionadas}"
            class="w-full rounded-xl border border-indigo-300 bg-white px-3 py-2.5 text-sm font-bold text-slate-900 focus:border-indigo-600 focus:outline-none" />
        </div>
        <div>
          <label class="block text-xs font-bold text-slate-700 mb-1">
            🩺 Nombre del Médico *
          </label>
          <input id="vale-medico" type="text" required
            placeholder="Ej. MED ROBERTO"
            value="${ultimoMedicoCapturado}"
            class="w-full rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-sm font-semibold text-slate-900 uppercase focus:border-emerald-600 focus:outline-none" />
        </div>
      </div>
    `
      : `
      <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div>
          <label class="block text-xs font-semibold text-slate-600 mb-1">
            🐄 Vaca(s) / Arete(s) (Opcional)
          </label>
          <input id="vale-vacas" type="text"
            placeholder="Ej. 4521"
            value="${vacasProtocoloSeleccionadas}"
            class="w-full rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-sm" />
        </div>
        <div>
          <label class="block text-xs font-semibold text-slate-600 mb-1">
            🩺 Médico / Responsable (Opcional)
          </label>
          <input id="vale-medico" type="text"
            placeholder="Ej. MED ROBERTO"
            value="${ultimoMedicoCapturado}"
            class="w-full rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-sm uppercase" />
        </div>
      </div>

      <div>
        <label class="block text-xs font-semibold text-slate-600 mb-1">Detalle / Corral / Observación</label>
        <input id="vale-motivo" type="text" placeholder="Ej. Corral 4 / Entrega urgente"
          class="w-full rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-sm" />
      </div>
    `;

  box.innerHTML = `
    <div class="bg-white rounded-2xl shadow-md border-2 border-emerald-500 overflow-hidden">
      <div class="bg-emerald-600 text-white px-5 py-3 flex flex-wrap items-center justify-between gap-2">
        <div class="flex flex-wrap items-center">
          <span class="font-bold text-base">🛒 Vale de Salida Múltiple (${valeSalidaItems.length} producto${valeSalidaItems.length === 1 ? "" : "s"})</span>
          ${badgeProtocolos}
        </div>
        <div class="flex items-center gap-2">
          ${
            esValeDeVacunas
              ? `<button type="button" onclick="abrirModalVacunas()" class="text-xs bg-teal-700 hover:bg-teal-800 px-3 py-1.5 rounded-lg font-semibold cursor-pointer">
                  + Ajustar Vacunas / Agujas
                </button>`
              : esValeDeProtocolos
                ? `<button type="button" onclick="abrirModalProtocolos()" class="text-xs bg-indigo-600 hover:bg-indigo-700 px-3 py-1.5 rounded-lg font-semibold cursor-pointer">
                    + Agregar otro protocolo
                  </button>`
                : ""
          }
          <button type="button" id="btn-vaciar-vale" class="text-xs bg-emerald-700 hover:bg-emerald-800 px-3 py-1.5 rounded-lg font-semibold">
            Vaciar lista
          </button>
        </div>
      </div>

      <div class="grid grid-cols-1 lg:grid-cols-12">
        <div class="lg:col-span-7 max-h-80 overflow-y-auto divide-y divide-slate-100 border-b lg:border-b-0 lg:border-r border-slate-200">
          ${filas}
        </div>

        <form id="form-confirmar-vale-multiple" class="lg:col-span-5 p-5 bg-slate-50 flex flex-col justify-between gap-4">
          <div class="space-y-3">
            <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label class="block text-xs font-semibold text-slate-600 mb-1">Tipo de Salida</label>
                <select id="vale-tipo" class="w-full rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-sm font-semibold">
                  <option value="SALIDA">Salida / Consumo Interno</option>
                  <option value="MERMA">Merma / Caducado</option>
                </select>
              </div>
              <div>
                <label class="block text-xs font-semibold text-slate-600 mb-1">
                  ${esValeDeVacunas ? "Corral Destino (Vacunación)" : esValeDeProtocolos ? "Corral Destino (Protocolos)" : "Área Destino"}
                </label>
                <select id="vale-destino-area" class="w-full rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-sm font-semibold">
                  ${opcionesDestino}
                </select>
              </div>
            </div>

            ${bloqueCamposDetalle}
          </div>

          <button type="submit" id="btn-confirmar-vale-submit"
            class="w-full bg-emerald-600 hover:bg-emerald-700 text-white font-bold py-3.5 rounded-xl text-sm shadow-sm">
            ✅ Confirmar Salida de ${valeSalidaItems.length} Producto(s)
          </button>
        </form>
      </div>
    </div>
  `;

  if (esValeDeVacunas) {
    const selDest = document.getElementById("vale-destino-area");
    if (selDest) {
      selDest.addEventListener("change", (e) => {
        destinoVacunaSeleccionado = e.target.value;
      });
    }
  } else if (esValeDeProtocolos) {
    const selDest = document.getElementById("vale-destino-area");
    if (selDest) {
      selDest.addEventListener("change", (e) => {
        destinoProtocoloSeleccionado = e.target.value;
      });
    }
  }

  const inpVacasVale = document.getElementById("vale-vacas");
  if (inpVacasVale) {
    inpVacasVale.addEventListener("input", (e) => {
      vacasProtocoloSeleccionadas = e.target.value;
      const inpModal = document.getElementById("protocolo-vacas-input");
      if (inpModal) inpModal.value = vacasProtocoloSeleccionadas;
    });
  }

  const inpMedicoVale = document.getElementById("vale-medico");
  if (inpMedicoVale) {
    inpMedicoVale.addEventListener("input", (e) => {
      ultimoMedicoCapturado = e.target.value.toUpperCase();
    });
  }

  box.querySelectorAll(".inp-vale-cant").forEach((inp) => {
    inp.addEventListener("change", (e) => {
      const idx = Number(e.target.dataset.valeIdx);
      const item = valeSalidaItems[idx];
      const val = Number(e.target.value);
      if (!val || val <= 0) {
        valeSalidaItems.splice(idx, 1);
      } else if (val > item.existencia_actual) {
        mostrarToast(
          `Máximo disponible en el lote: ${item.existencia_actual}`,
          "warning",
        );
        item.cantidad = item.existencia_actual;
      } else {
        item.cantidad = val;
      }
      renderCarritoValeSalida();
    });
  });

  box.querySelectorAll(".btn-vale-del").forEach((btn) => {
    btn.addEventListener("click", () => {
      valeSalidaItems.splice(Number(btn.dataset.valeDel), 1);
      if (!valeSalidaItems.length) {
        protocolosCargadosEnVale = [];
        vacunasCargadasEnVale = [];
        vacasProtocoloSeleccionadas = "";
      }
      renderCarritoValeSalida();
    });
  });

  document.getElementById("btn-vaciar-vale").addEventListener("click", () => {
    valeSalidaItems.length = 0;
    protocolosCargadosEnVale = [];
    vacunasCargadasEnVale = [];
    vacasProtocoloSeleccionadas = "";
    renderCarritoValeSalida();
  });

  document
    .getElementById("form-confirmar-vale-multiple")
    .addEventListener("submit", async (e) => {
      e.preventDefault();
      const btn = document.getElementById("btn-confirmar-vale-submit");
      btn.disabled = true;
      btn.textContent = "Registrando salida...";

      const tipo = document.getElementById("vale-tipo").value;
      const areaDest = document.getElementById("vale-destino-area").value;
      const vacasTxt = (
        document.getElementById("vale-vacas")?.value || ""
      ).trim();
      const medicoTxt = (document.getElementById("vale-medico")?.value || "")
        .trim()
        .toUpperCase();
      const detalleLibre = (
        document.getElementById("vale-motivo")?.value || ""
      ).trim();

      if (medicoTxt) {
        ultimoMedicoCapturado = medicoTxt;
      }

      const partesDetalle = [
        vacasTxt ? `Vacas: ${vacasTxt}` : "",
        medicoTxt ? `Médico: ${medicoTxt}` : "",
        esValeDeVacunas
          ? `Vacunación: ${vacunasCargadasEnVale.join(", ")}`
          : esValeDeProtocolos
            ? `Protocolos: ${protocolosCargadosEnVale.join(", ")}`
            : detalleLibre,
      ].filter(Boolean);

      const motivoFinal = partesDetalle.length
        ? `${areaDest} - ${partesDetalle.join(" | ")}`
        : areaDest;

      try {
        const res = await registrarValeSalidaMultiple({
          items: valeSalidaItems,
          id_rancho: state.activeRanchId,
          tipo_movimiento: tipo,
          motivo_destino: motivoFinal,
          id_usuario: state.currentUser.id_usuario,
        });

        valeSalidaItems.length = 0;
        protocolosCargadosEnVale = [];
        vacunasCargadasEnVale = [];
        vacasProtocoloSeleccionadas = "";
        renderCarritoValeSalida();

        if (res.offline) {
          mostrarToast(
            `Guardado offline (${res.total} productos • ${res.folio}).`,
            "warning",
          );
        } else {
          mostrarToast(
            `✅ Salida registrada (${res.total} productos • Folio ${res.folio}).`,
            "success",
          );
          await actualizarContadorAlertas();
          if (state.selectedProduct) {
            const cod = state.selectedProduct.codigo_barras;
            state.selectedProduct = null;
            procesarCodigoEscaneado(cod, "MANUAL");
          }
        }
      } catch (err) {
        mostrarToast(err.message, "error");
        btn.disabled = false;
        btn.textContent = `✅ Confirmar Salida de ${valeSalidaItems.length} Producto(s)`;
      }
    });
}

function renderVistaEscaner(container) {
  const areaNombre =
    AREA_NAMES[state.activeAreaFilter] || state.activeAreaFilter;
  container.innerHTML = `
    <div class="space-y-6">
      <div class="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <div class="lg:col-span-5 space-y-4">
          <div class="bg-white p-4 rounded-2xl shadow-sm border border-slate-200">
            <div class="flex flex-wrap items-center justify-between mb-3 gap-2">
              <div>
                <h2 class="font-bold text-slate-800">Lector de Código</h2>
                <span class="text-[11px] text-emerald-700 font-semibold">${areaNombre}</span>
              </div>
              <div class="flex flex-wrap items-center gap-1.5">
                <button type="button" onclick="abrirModalProtocolos()" class="text-xs bg-indigo-600 hover:bg-indigo-700 text-white px-2.5 py-1.5 rounded-lg font-semibold cursor-pointer">
                  💉 Protocolos
                </button>
                <button type="button" onclick="abrirModalVacunas()" class="text-xs bg-teal-600 hover:bg-teal-700 text-white px-2.5 py-1.5 rounded-lg font-semibold cursor-pointer">
                  🐄 Vacunación
                </button>
                <button id="btn-toggle-cam" class="text-xs bg-emerald-600 text-white px-2.5 py-1.5 rounded-lg font-medium">
                  Cámara
                </button>
              </div>
            </div>

            <label for="chk-pistoleo-directo" class="mb-3 flex items-center justify-between gap-2 px-3 py-2 rounded-xl border cursor-pointer transition ${modoPistoleoDirecto ? "bg-amber-50 border-amber-400 text-amber-950" : "bg-slate-50 border-slate-200 text-slate-700"}">
              <div class="flex items-center gap-2">
                <input id="chk-pistoleo-directo" type="checkbox" ${modoPistoleoDirecto ? "checked" : ""}
                  class="w-4 h-4 accent-emerald-600 rounded cursor-pointer" />
                <div>
                  <span class="text-xs font-bold block leading-tight">⚡ Pistoleo directo (+1 al vale)</span>
                  <span class="text-[10px] text-slate-500">Cada escaneo agrega 1 pza sin dar clic en Agregar</span>
                </div>
              </div>
              <span id="badge-pistoleo-estado" class="text-[10px] font-extrabold px-2 py-0.5 rounded-full ${modoPistoleoDirecto ? "bg-amber-400 text-slate-950" : "bg-slate-200 text-slate-600"}">
                ${modoPistoleoDirecto ? "ACTIVO" : "OFF"}
              </span>
            </label>
            
            <div id="reader" class="w-full overflow-hidden rounded-xl bg-slate-900 min-h-[180px] flex items-center justify-center text-slate-400 text-xs text-center px-4">
              Cámara en espera (en PC usa tu pistola láser directo)
            </div>

            <form id="form-buscar-nombre" class="mt-4 flex gap-2">
              <input id="input-buscar-nombre" type="text" placeholder="Buscar producto, PROT-... o VAC-..." 
                class="flex-1 rounded-xl border border-slate-300 px-3 py-2.5 text-sm focus:border-emerald-600 focus:outline-none" />
              <button type="submit" class="bg-slate-800 text-white px-4 py-2.5 rounded-xl text-sm font-medium">
                Buscar
              </button>
            </form>
            <div id="search-suggestions" class="mt-2 space-y-1"></div>
          </div>
        </div>

        <div id="scan-result-panel" class="lg:col-span-7">
          <div class="bg-white p-8 rounded-2xl border border-dashed border-slate-300 text-center text-slate-400">
            Escanea un código de barras con la cámara o pistola láser, o búscalo por nombre para agregarlo al vale de salida, dar entrada o hacer traspasos.
          </div>
        </div>
      </div>

      <div id="vale-carrito-container" class="w-full"></div>
    </div>
  `;

  renderCarritoValeSalida();

  const chkPistoleo = document.getElementById("chk-pistoleo-directo");
  if (chkPistoleo) {
    chkPistoleo.addEventListener("change", (e) => {
      modoPistoleoDirecto = e.target.checked;
      window.__pistoleoDirectoActivo = modoPistoleoDirecto;
      const badge = document.getElementById("badge-pistoleo-estado");
      const label = chkPistoleo.closest("label");
      if (modoPistoleoDirecto) {
        badge.textContent = "ACTIVO";
        badge.className =
          "text-[10px] font-extrabold px-2 py-0.5 rounded-full bg-amber-400 text-slate-950";
        label.className =
          "mb-3 flex items-center justify-between gap-2 px-3 py-2 rounded-xl border cursor-pointer transition bg-amber-50 border-amber-400 text-amber-950";
        mostrarToast(
          "⚡ Pistoleo directo activado: cada escaneo sumará +1 al vale.",
          "info",
        );
      } else {
        badge.textContent = "OFF";
        badge.className =
          "text-[10px] font-extrabold px-2 py-0.5 rounded-full bg-slate-200 text-slate-600";
        label.className =
          "mb-3 flex items-center justify-between gap-2 px-3 py-2 rounded-xl border cursor-pointer transition bg-slate-50 border-slate-200 text-slate-700";
      }
      document.getElementById("input-buscar-nombre")?.blur();
    });
  }

  const btnCam = document.getElementById("btn-toggle-cam");
  btnCam.addEventListener("click", async () => {
    if (scanner.isCameraRunning) {
      await scanner.stopCamera();
      btnCam.textContent = "Cámara";
      btnCam.classList.replace("bg-red-600", "bg-emerald-600");
    } else {
      try {
        await scanner.startCamera("reader");
        btnCam.textContent = "Detener";
        btnCam.classList.replace("bg-emerald-600", "bg-red-600");
      } catch (err) {
        mostrarToast(err.message, "error");
      }
    }
  });

  document
    .getElementById("form-buscar-nombre")
    .addEventListener("submit", async (e) => {
      e.preventDefault();
      const val = document.getElementById("input-buscar-nombre").value.trim();
      if (!val) return;

      const valNormalizado = normalizarCodigoProtocolo(val);
      if (valNormalizado.startsWith("PROT-")) {
        const cargado = await buscarYAgregarProtocoloPorCodigo(
          valNormalizado,
          1,
        );
        document.getElementById("input-buscar-nombre").value = "";
        if (!cargado) {
          mostrarToast(
            `No se encontró el protocolo "${valNormalizado}" en ${state.activeRanchId}.`,
            "warning",
          );
        }
        return;
      }

      const valVacunaNorm = normalizarCodigoVacuna(val);
      if (valVacunaNorm.startsWith("VAC-")) {
        document.getElementById("input-buscar-nombre").value = "";
        await abrirModalVacunas(valVacunaNorm);
        return;
      }

      const valInternoNormalizado = normalizarCodigoInternoEscaneado(val);
      const sugerenciasBox = document.getElementById("search-suggestions");
      const coincidencias = await buscarProductosPorNombre(
        valInternoNormalizado,
        state.activeAreaFilter,
      );

      if (coincidencias.length === 1) {
        sugerenciasBox.innerHTML = "";
        procesarCodigoEscaneado(coincidencias[0].codigo_barras, "MANUAL");
      } else if (coincidencias.length > 1) {
        sugerenciasBox.innerHTML = coincidencias
          .map(
            (p) => `
          <button type="button" data-code="${p.codigo_barras}"
            class="btn-sugerencia w-full text-left px-3 py-2 rounded-lg bg-slate-50 hover:bg-emerald-50 border border-slate-200 text-xs flex justify-between">
            <span class="font-semibold text-slate-800">${p.nombre}</span>
            <span class="font-mono text-slate-500">${p.codigo_barras}</span>
          </button>`,
          )
          .join("");

        document.querySelectorAll(".btn-sugerencia").forEach((b) => {
          b.addEventListener("click", () => {
            sugerenciasBox.innerHTML = "";
            procesarCodigoEscaneado(b.dataset.code, "MANUAL");
          });
        });
      } else {
        sugerenciasBox.innerHTML = "";
        mostrarToast(
          "No se encontró ningún producto en esta área. Si es nuevo, regístralo en Alta.",
          "warning",
        );
      }
    });
}

function generarUrlWhatsappReorden(producto, stockActual) {
  const ranchoNombre = RANCH_NAMES[state.activeRanchId] || state.activeRanchId;
  const maxStock = Number(producto.stock_maximo || 0);
  const cantPedir =
    producto.cantidad_pedir !== undefined
      ? Number(producto.cantidad_pedir)
      : maxStock > 0
        ? Math.max(0, Number((maxStock - Number(stockActual || 0)).toFixed(3)))
        : 0;

  const texto = [
    `*SOLICITUD DE REORDEN - VETALMACÉN (${producto.area || "FARMACIA"})*`,
    `*Rancho:* ${ranchoNombre}`,
    `*Producto:* ${producto.nombre}`,
    producto.principio_activo
      ? `*Principio Activo:* ${producto.principio_activo}`
      : null,
    `*Código:* ${producto.codigo_barras}`,
    `*Existencia Actual:* ${stockActual} ${producto.unidad_medida} (Mín: ${producto.stock_minimo}${maxStock > 0 ? ` / Máx: ${maxStock}` : ""})`,
    cantPedir > 0
      ? `*Cantidad a Pedir (para llegar a Máx):* *${cantPedir} ${producto.unidad_medida}*`
      : null,
    `*Solicita:* ${state.currentUser.nombre}`,
  ]
    .filter(Boolean)
    .join("\n");

  return `https://wa.me/${COMPRAS_WHATSAPP.phone}?text=${encodeURIComponent(texto)}`;
}

async function procesarCodigoEscaneado(codigo, source = "MANUAL") {
  if (
    window.__conteoRapidoActivo &&
    typeof window.__registrarEscaneoConteo === "function"
  ) {
    await window.__registrarEscaneoConteo(codigo);
    return;
  }

  if (
    state.currentUser &&
    esRolSoloEntradas(state.currentUser.rol) &&
    state.activeView === "entradas-lector"
  ) {
    await evaluarCodigoParaEntrada(codigo, source);
    return;
  }

  const codigoLimpio = normalizarCodigoProtocolo(codigo);
  if (codigoLimpio.startsWith("PROT-")) {
    if (state.activeView !== "escaner") {
      await cambiarVista("escaner");
    }
    const cargado = await buscarYAgregarProtocoloPorCodigo(codigoLimpio, 1);
    const panel = document.getElementById("scan-result-panel");
    if (cargado) {
      if (panel) {
        panel.innerHTML = `
          <div class="bg-indigo-50 border border-indigo-200 p-6 rounded-2xl text-center space-y-1">
            <div class="text-sm font-bold text-indigo-900">💉 Protocolo cargado al vale: ${codigoLimpio}</div>
            <div class="text-xs text-indigo-700">Corral: <b>${destinoProtocoloSeleccionado}</b> • Ingresa el arete de la(s) vaca(s) y el médico abajo.</div>
          </div>
        `;
      }
      setTimeout(() => {
        document.getElementById("vale-vacas")?.focus();
      }, 100);
    } else {
      mostrarToast(
        `No se encontró el protocolo "${codigoLimpio}" en ${state.activeRanchId}.`,
        "warning",
      );
    }
    return;
  }

  const codigoVacuna = normalizarCodigoVacuna(codigo);
  if (codigoVacuna.startsWith("VAC-")) {
    if (state.activeView !== "escaner") {
      await cambiarVista("escaner");
    }
    await abrirModalVacunas(codigoVacuna);
    return;
  }

  if (state.activeView !== "escaner") {
    await cambiarVista("escaner");
  }

  const codigoBusqueda = normalizarCodigoInternoEscaneado(codigo);

  const inputCantActual = document.getElementById("mov-cantidad");
  if (
    !modoPistoleoDirecto &&
    inputCantActual &&
    state.selectedProduct &&
    String(state.selectedProduct.codigo_barras || "").toUpperCase() ===
      codigoBusqueda
  ) {
    const valActual = Number(inputCantActual.value || 0);
    inputCantActual.value = valActual + 1;
    inputCantActual.focus();
    inputCantActual.select();
    mostrarToast(`+1 unidad → Total: ${inputCantActual.value}`, "info");
    return;
  }

  if (source === "CAMARA" && scanner && scanner.isCameraRunning) {
    await scanner.stopCamera();
    const btnCam = document.getElementById("btn-toggle-cam");
    if (btnCam) {
      btnCam.textContent = "Cámara";
      btnCam.classList.replace("bg-red-600", "bg-emerald-600");
    }
  }

  const panel = document.getElementById("scan-result-panel");
  panel.innerHTML = `<div class="bg-white p-6 rounded-2xl shadow-sm text-center text-slate-500">Consultando código <b>${codigoBusqueda}</b>...</div>`;

  try {
    let producto = await buscarProductoPorCodigo(
      codigoBusqueda,
      state.activeRanchId,
      state.activeAreaFilter,
    );

    if (!producto && state.activeAreaFilter !== "TODAS") {
      producto = await buscarProductoPorCodigo(
        codigoBusqueda,
        state.activeRanchId,
        "TODAS",
      );
    }

    if (!producto) {
      panel.innerHTML = `
        <div class="bg-amber-50 border border-amber-200 p-4 rounded-2xl mb-4 text-sm text-amber-800">
          El código <b>${codigoBusqueda}</b> no está registrado en el catálogo. Completa los datos para darlo de alta:
        </div>
        <div id="inline-alta-container"></div>
      `;
      renderFormularioAltaOEntrada(
        document.getElementById("inline-alta-container"),
        codigoBusqueda,
      );
      panel.scrollIntoView({ behavior: "smooth", block: "start" });
      setTimeout(() => {
        const inpNombre = document.getElementById("alta-nombre");
        if (inpNombre) inpNombre.focus();
      }, 150);
      return;
    }

    if (modoPistoleoDirecto && source !== "MANUAL") {
      if (!producto.lotes || producto.lotes.length === 0) {
        mostrarToast(
          `⚠️ ${producto.nombre} (${producto.codigo_barras}) no tiene lotes disponibles en ${RANCH_NAMES[state.activeRanchId]}.`,
          "warning",
        );
        return;
      }

      const primerLote = producto.lotes[0];
      const agregado = agregarItemAlCarritoInterno(producto, primerLote, 1);
      if (agregado) {
        const enValeActual = valeSalidaItems.find(
          (it) =>
            it.codigo_barras === producto.codigo_barras &&
            Number(it.id_lote_interno) === Number(primerLote.id_lote_interno),
        );
        mostrarToast(
          `⚡ +1 ${producto.nombre} en el vale (Total: ${enValeActual ? enValeActual.cantidad : 1} ${producto.unidad_medida})`,
          "success",
        );
      }
      state.selectedProduct = null;
      panel.innerHTML = `
        <div class="bg-emerald-50 border border-emerald-200 p-6 rounded-2xl text-center space-y-1">
          <div class="text-sm font-bold text-emerald-900">⚡ Agregado al vale: ${producto.nombre}</div>
          <div class="text-xs text-emerald-700">Sigue escaneando el siguiente producto con tu pistola láser...</div>
        </div>
      `;
      return;
    }

    state.selectedProduct = producto;
    const minVal = Number(producto.stock_minimo || 0);
    const maxVal = Number(producto.stock_maximo || 0);
    const esSobrePedido = minVal === 0 && maxVal === 0;
    const stockBajo = !esSobrePedido && producto.stock_total <= minVal;
    const cantPedirScan =
      maxVal > 0
        ? Math.max(0, Number((maxVal - producto.stock_total).toFixed(3)))
        : 0;

    const whatsappUrl = generarUrlWhatsappReorden(
      producto,
      producto.stock_total,
    );

    const opcionesLotes = producto.lotes.length
      ? producto.lotes
          .map(
            (l) =>
              `<option value="${l.id_lote_interno}">Lote: ${l.numero_lote} | Cad: ${l.fecha_caducidad || "N/A"} | Disp: ${l.existencia_actual}</option>`,
          )
          .join("")
      : `<option value="">Sin existencias en ${RANCH_NAMES[state.activeRanchId]}</option>`;

    const otrosRanchos = Object.entries(RANCH_NAMES)
      .filter(([k]) => k !== state.activeRanchId)
      .map(([k, nom]) => `<option value="${k}">${nom}</option>`)
      .join("");

    panel.innerHTML = `
      <div class="bg-white p-5 rounded-2xl shadow-sm border border-slate-200 space-y-4">
        <div class="flex justify-between items-start border-b border-slate-100 pb-3">
          <div>
            <div class="flex items-center gap-2">
                <span class="text-xs font-mono bg-slate-100 px-2 py-0.5 rounded text-slate-600">${producto.codigo_barras}</span>
                <span class="text-[11px] font-bold px-2 py-0.5 rounded ${producto.area === "ALMACEN" ? "bg-amber-100 text-amber-800" : producto.area === "MANTENIMIENTO" ? "bg-blue-100 text-blue-800" : "bg-emerald-100 text-emerald-800"}">${producto.area || "FARMACIA"}</span>
                <button type="button" id="btn-reimprimir-scan" class="text-xs text-slate-500 hover:text-slate-900 underline">🖨️ Etiqueta</button>
            </div>
            <h3 class="text-xl font-bold text-slate-900 mt-1">${producto.nombre}</h3>
            <p class="text-sm text-slate-500">${producto.principio_activo || "Sin principio activo"} • ${producto.categoria}</p>
          </div>
          <div class="text-right">
            <span class="text-xs text-slate-400 block">Stock en ${RANCH_NAMES[state.activeRanchId]}</span>
            <span class="text-2xl font-extrabold ${stockBajo ? "text-red-600" : "text-emerald-600"}">
              ${producto.stock_total} <small class="text-xs font-normal">${producto.unidad_medida}</small>
            </span>
            ${
              !esSobrePedido
                ? `<span class="text-[11px] text-slate-400 block">Mín: ${minVal}${maxVal > 0 ? ` • Máx: ${maxVal}` : ""}</span>`
                : `<span class="text-[11px] text-slate-400 block">Sobre pedido</span>`
            }
          </div>
        </div>

        ${
          stockBajo
            ? `<div class="bg-red-50 border border-red-200 rounded-xl p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <span class="text-xs font-semibold text-red-700">⚠️ Stock en nivel mínimo (${minVal} ${producto.unidad_medida})${cantPedirScan > 0 ? ` • Pedir: <b>${cantPedirScan} ${producto.unidad_medida}</b>` : ""}</span>
                <a href="${whatsappUrl}" target="_blank" rel="noopener"
                  class="inline-flex items-center justify-center gap-1.5 bg-green-600 hover:bg-green-700 text-white text-xs font-semibold px-3 py-2 rounded-lg">
                  📲 Pedir a ${COMPRAS_WHATSAPP.nombre}
                </a>
              </div>`
            : ""
        }

        <form id="form-movimiento-rapido" class="space-y-3">
          <div class="grid grid-cols-1 md:grid-cols-3 gap-3">
            <div>
              <label class="block text-xs font-semibold text-slate-500 mb-1">Operación</label>
              <select id="mov-tipo" class="w-full rounded-xl border border-slate-300 px-3 py-2.5 text-sm font-medium">
                <option value="VALE">🛒 Agregar a Vale de Salida</option>
                <option value="TRASPASO">🚚 Traspaso a Otro Rancho</option>
              </select>
            </div>
            <div>
              <label class="block text-xs font-semibold text-slate-500 mb-1">Lote (Prioridad FEFO)</label>
              <select id="mov-lote" required class="w-full rounded-xl border border-slate-300 px-3 py-2.5 text-sm">
                ${opcionesLotes}
              </select>
            </div>
            <div>
              <label class="block text-xs font-semibold text-slate-500 mb-1">Cantidad (${producto.unidad_medida})</label>
              <input id="mov-cantidad" type="number" step="0.01" min="0.01" required value="1"
                class="w-full rounded-xl border border-emerald-500 bg-emerald-50/30 font-bold px-3 py-2.5 text-base" />
            </div>
          </div>

          <div id="box-destino-rancho" class="hidden grid grid-cols-1 md:grid-cols-2 gap-3 bg-emerald-50/60 p-3 rounded-xl border border-emerald-200">
            <div>
              <label class="block text-xs font-semibold text-emerald-800 mb-1">Rancho Destino *</label>
              <select id="mov-rancho-destino" class="w-full rounded-xl border border-emerald-400 bg-white px-3 py-2 text-sm font-semibold">
                ${otrosRanchos}
              </select>
            </div>
            <div>
              <label class="block text-xs font-semibold text-emerald-800 mb-1">Nota / Chofer (Opcional)</label>
              <input id="mov-motivo" type="text" placeholder="Ej. Envío urgente"
                class="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm" />
            </div>
          </div>

          <div class="flex flex-wrap gap-3 pt-1">
            <button type="submit" id="btn-submit-mov" ${!producto.lotes.length ? "disabled" : ""} 
              class="flex-1 bg-emerald-600 hover:bg-emerald-700 disabled:bg-slate-300 text-white font-semibold py-3 rounded-xl text-sm">
              + Agregar al Vale de Salida
            </button>
            <button type="button" id="btn-sumar-lote" 
              class="bg-slate-800 hover:bg-slate-900 text-white font-semibold px-4 py-3 rounded-xl text-sm">
              + Entrada / Nuevo Lote
            </button>
          </div>
        </form>
      </div>
    `;

    setTimeout(() => {
      const inpCant = document.getElementById("mov-cantidad");
      if (inpCant && producto.lotes.length) {
        inpCant.focus();
        inpCant.select();
      } else if (!producto.lotes.length) {
        document.getElementById("btn-sumar-lote")?.focus();
      }
    }, 150);

    document
      .getElementById("btn-reimprimir-scan")
      .addEventListener("click", () => {
        imprimirEtiquetaCodigo(
          producto.codigo_barras,
          producto.nombre,
          producto.principio_activo || "",
        );
      });

    const selectTipo = document.getElementById("mov-tipo");
    selectTipo.addEventListener("change", () => {
      const esTraspaso = selectTipo.value === "TRASPASO";
      document
        .getElementById("box-destino-rancho")
        .classList.toggle("hidden", !esTraspaso);
      document.getElementById("btn-submit-mov").textContent = esTraspaso
        ? "🚚 Ejecutar Traspaso entre Ranchos"
        : "+ Agregar al Vale de Salida";
    });

    document
      .getElementById("form-movimiento-rapido")
      .addEventListener("submit", async (e) => {
        e.preventDefault();
        const tipo = selectTipo.value;
        const cantidadVal = Number(
          document.getElementById("mov-cantidad").value,
        );
        const loteId = Number(document.getElementById("mov-lote").value);

        try {
          if (tipo === "TRASPASO") {
            const ranchoDest =
              document.getElementById("mov-rancho-destino").value;
            const detalle = document.getElementById("mov-motivo").value.trim();
            await registrarTraspasoEntreRanchos({
              producto,
              id_lote_interno: loteId,
              rancho_origen: state.activeRanchId,
              rancho_destino: ranchoDest,
              cantidad: cantidadVal,
              nota: detalle,
              id_usuario: state.currentUser.id_usuario,
            });
            mostrarToast(
              `Traspaso enviado a ${RANCH_NAMES[ranchoDest]}.`,
              "success",
            );
            await actualizarContadorAlertas();
            state.selectedProduct = null;
            procesarCodigoEscaneado(producto.codigo_barras, "MANUAL");
            return;
          }

          const loteObj = producto.lotes.find(
            (l) => Number(l.id_lote_interno) === loteId,
          );
          if (!loteObj) {
            mostrarToast("Selecciona un lote válido.", "error");
            return;
          }

          const ok = agregarItemAlCarritoInterno(
            producto,
            loteObj,
            cantidadVal,
          );
          if (!ok) return;

          mostrarToast(
            `Agregado al vale: ${cantidadVal} ${producto.unidad_medida} de ${producto.nombre}`,
            "success",
          );

          state.selectedProduct = null;
          const inpBuscar = document.getElementById("input-buscar-nombre");
          if (inpBuscar) {
            inpBuscar.value = "";
            inpBuscar.focus();
          }
        } catch (err) {
          mostrarToast(err.message, "error");
        }
      });

    document.getElementById("btn-sumar-lote").addEventListener("click", () => {
      renderFormularioAltaOEntrada(panel, producto.codigo_barras, producto);
    });
  } catch (err) {
    panel.innerHTML = `<div class="bg-red-50 text-red-600 p-4 rounded-xl text-sm">Error: ${err.message}</div>`;
  }
}

// ============================================================================
// VISTA 2: ALTA DE PRODUCTO + IMPORTACIÓN MASIVA DESDE EXCEL (.XLSX / .CSV)
// ============================================================================
function renderFormularioAltaOEntrada(
  container,
  codigoPrecargado = "",
  productoExistente = null,
) {
  const esAltaSinEscaneo = !codigoPrecargado && !productoExistente;
  const codigoInicial = codigoPrecargado || generarCodigoInterno();
  const esAdmin = state.currentUser && state.currentUser.rol === "ADMIN";

  const nombreVal = productoExistente ? productoExistente.nombre : "";
  const principioVal =
    productoExistente && productoExistente.principio_activo
      ? productoExistente.principio_activo
      : "";
  const catActual = productoExistente ? productoExistente.categoria : "";
  const uniActual = productoExistente ? productoExistente.unidad_medida : "";
  const minActual =
    productoExistente && productoExistente.stock_minimo !== undefined
      ? productoExistente.stock_minimo
      : 2;
  const maxActual =
    productoExistente && productoExistente.stock_maximo !== undefined
      ? productoExistente.stock_maximo
      : 0;
  const costoActual =
    productoExistente && productoExistente.costo_unitario !== undefined
      ? productoExistente.costo_unitario
      : "";

  const categoriasDisponibles = CATEGORIAS_ALMACEN.filter(
    (c) =>
      state.activeAreaFilter === "TODAS" || c.area === state.activeAreaFilter,
  );

  const opcionesCategorias = categoriasDisponibles
    .map(
      (c) =>
        `<option value="${c.code}" ${catActual === c.code ? "selected" : ""}>${c.label}</option>`,
    )
    .join("");

  const opcionesUnidades = UNIDADES_MEDIDA.map(
    (u) =>
      `<option value="${u}" ${uniActual === u ? "selected" : ""}>${u}</option>`,
  ).join("");

  const selectorRanchoAlta = esAdmin
    ? `<select id="alta-rancho" class="rounded-lg border border-emerald-300 bg-white px-2.5 py-1 text-xs font-bold text-emerald-900">
            ${Object.entries(RANCH_NAMES)
              .map(
                ([k, nom]) =>
                  `<option value="${k}" ${state.activeRanchId === k ? "selected" : ""}>${nom}</option>`,
              )
              .join("")}
           </select>`
    : `<span class="font-bold text-emerald-900">${RANCH_NAMES[state.activeRanchId] || state.activeRanchId}</span>`;

  const areaBadgeTexto =
    state.activeAreaFilter === "FARMACIA"
      ? "💊 Farmacia"
      : state.activeAreaFilter === "ALMACEN"
        ? "📦 Almacén"
        : state.activeAreaFilter === "MANTENIMIENTO"
          ? "🛠️ Mantenimiento"
          : "🌐 Según Categoría";

  const bloqueImportacionMasiva =
    !productoExistente && !codigoPrecargado
      ? `
        <div class="bg-white p-5 rounded-2xl shadow-sm border border-slate-200 space-y-4 mt-6">
            <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-100 pb-3">
                <div>
                    <h3 class="font-bold text-base text-slate-800">📥 Importación Masiva desde Excel (.xlsx / .csv)</h3>
                    <p class="text-xs text-slate-500">Carga decenas de productos y lotes de una sola vez al almacén destino seleccionado arriba.</p>
                </div>
                <button type="button" id="btn-descargar-plantilla-csv" class="text-xs bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border border-emerald-200 font-semibold px-3.5 py-2 rounded-xl">
                    📊 Descargar Plantilla Excel (.xlsx)
                </button>
            </div>

            <div class="flex flex-col sm:flex-row items-stretch sm:items-center gap-3">
                <input id="input-csv-masivo" type="file" accept=".xlsx,.xls,.csv" class="flex-1 text-xs text-slate-600 file:mr-3 file:py-2 file:px-4 file:rounded-xl file:border-0 file:text-xs file:font-semibold file:bg-emerald-50 file:text-emerald-700 hover:file:bg-emerald-100" />
                <button type="button" id="btn-ejecutar-importacion" class="hidden bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold px-5 py-2.5 rounded-xl">
                    Subir Filas al Inventario
                </button>
            </div>
            <div id="preview-csv-masivo"></div>
        </div>
        `
      : "";

  container.innerHTML = `
    <form id="form-alta-entrada" class="bg-white p-5 rounded-2xl shadow-sm border border-slate-200 space-y-4">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <h3 class="font-bold text-lg text-slate-800">
          ${productoExistente ? `Registrar Entrada: ${productoExistente.nombre}` : "Alta de Producto y Entrada"}
        </h3>
        <div class="flex flex-wrap items-center gap-2">
          <div class="flex items-center gap-1.5 bg-emerald-50 border border-emerald-200 px-3 py-1 rounded-xl text-xs">
            <span class="text-emerald-700">📍 Destino:</span>
            ${selectorRanchoAlta}
            <span class="text-emerald-800 font-semibold">(${areaBadgeTexto})</span>
          </div>
          <span class="text-xs ${esAltaSinEscaneo ? "bg-emerald-100 text-emerald-800" : "bg-slate-100 text-slate-700"} px-2.5 py-1 rounded-full font-semibold">
            ${esAltaSinEscaneo ? "Código automático" : "Código escaneado"}
          </span>
        </div>
      </div>

      <div id="barcode-preview-box" class="bg-slate-50 border border-slate-200 rounded-xl p-3 flex flex-col sm:flex-row items-center justify-between gap-3">
        <svg id="barcode-svg" class="max-h-16"></svg>
        <button type="button" id="btn-imprimir-etiqueta" class="text-xs bg-slate-800 hover:bg-slate-900 text-white px-3.5 py-2.5 rounded-lg font-medium">
          🖨️ Imprimir / Guardar Etiqueta
        </button>
      </div>

      <div class="grid grid-cols-1 md:grid-cols-2 gap-3">
        <div>
          <label class="block text-xs font-semibold text-slate-500 mb-1">Nombre Comercial *</label>
          <input id="alta-nombre" type="text" required value="${nombreVal}" ${productoExistente ? "readonly" : ""}
            class="w-full rounded-xl border border-slate-300 px-3 py-2.5 text-sm" />
        </div>
        <div>
          <label class="block text-xs font-semibold text-slate-500 mb-1">Principio Activo / Especificación</label>
          <input id="alta-principio" type="text" value="${principioVal}"
            class="w-full rounded-xl border border-slate-300 px-3 py-2.5 text-sm" />
        </div>
      </div>

      <div class="grid grid-cols-1 md:grid-cols-3 gap-3">
        <div>
          <label class="block text-xs font-semibold text-slate-500 mb-1">Categoría *</label>
          <select id="alta-categoria" class="w-full rounded-xl border border-slate-300 px-3 py-2.5 text-sm">
            ${opcionesCategorias}
          </select>
        </div>
        <div>
          <label class="block text-xs font-semibold text-slate-500 mb-1">Unidad de Medida *</label>
          <select id="alta-unidad" class="w-full rounded-xl border border-slate-300 px-3 py-2.5 text-sm">
            ${opcionesUnidades}
          </select>
        </div>
        <div>
          <label class="block text-xs font-semibold text-slate-500 mb-1">Costo Unitario $ (Opcional)</label>
          <input id="alta-costo" type="number" step="0.01" min="0" value="${costoActual}" placeholder="Ej. 245.50"
            class="w-full rounded-xl border border-slate-300 px-3 py-2.5 text-sm" />
        </div>
      </div>

      <div class="grid grid-cols-1 md:grid-cols-6 gap-3 pt-2 border-t border-slate-100">
        <div>
          <label class="block text-xs font-semibold text-slate-500 mb-1">Número de Lote *</label>
          <input id="alta-lote" type="text" required placeholder="Ej. L-2026A"
            class="w-full rounded-xl border border-slate-300 px-3 py-2.5 text-sm" />
        </div>
        <div>
          <label class="block text-xs font-semibold text-slate-500 mb-1">Caducidad</label>
          <input id="alta-caducidad" type="date"
            class="w-full rounded-xl border border-slate-300 px-3 py-2.5 text-sm" />
        </div>
        <div>
          <label class="block text-xs font-semibold text-slate-500 mb-1">Cantidad Entra *</label>
          <input id="alta-cantidad" type="number" step="0.01" min="0.01" required
            class="w-full rounded-xl border border-slate-300 px-3 py-2.5 text-sm" />
        </div>
        <div>
          <label class="block text-xs font-semibold text-slate-500 mb-1">Stock Mínimo</label>
          <input id="alta-minimo" type="number" step="0.01" min="0" value="${minActual}"
            class="w-full rounded-xl border border-slate-300 px-3 py-2.5 text-sm" />
        </div>
        <div>
          <label class="block text-xs font-semibold text-slate-500 mb-1">Stock Máximo</label>
          <input id="alta-maximo" type="number" step="0.01" min="0" value="${maxActual}"
            class="w-full rounded-xl border border-slate-300 px-3 py-2.5 text-sm" />
        </div>
        <div>
          <label class="block text-xs font-semibold text-slate-500 mb-1">Anaquel / Refri</label>
          <input id="alta-anaquel" type="text" placeholder="Ej. Refri 1"
            class="w-full rounded-xl border border-slate-300 px-3 py-2.5 text-sm" />
        </div>
      </div>

      <button type="submit" class="w-full bg-emerald-600 hover:bg-emerald-700 text-white font-semibold py-3 rounded-xl text-sm">
        Guardar y Sumar al Inventario
      </button>
    </form>
    ${bloqueImportacionMasiva}
  `;

  if (window.JsBarcode && codigoInicial) {
    try {
      window.JsBarcode("#barcode-svg", codigoInicial, {
        format: "CODE128",
        width: 2,
        height: 45,
        displayValue: true,
        fontSize: 13,
        margin: 4,
      });
    } catch (e) {
      console.warn("Código no válido para barra:", e);
    }
  }

  document
    .getElementById("btn-imprimir-etiqueta")
    .addEventListener("click", () => {
      const nombreProd =
        document.getElementById("alta-nombre").value.trim() ||
        "Producto VetAlmacén";
      const loteTxt = document.getElementById("alta-lote").value.trim();
      const cadTxt = document.getElementById("alta-caducidad").value;
      const sub = [
        loteTxt ? `Lote: ${loteTxt}` : "",
        cadTxt ? `Cad: ${cadTxt}` : "",
      ]
        .filter(Boolean)
        .join(" • ");
      imprimirEtiquetaCodigo(codigoInicial, nombreProd, sub);
    });

  document
    .getElementById("form-alta-entrada")
    .addEventListener("submit", async (e) => {
      e.preventDefault();
      const ranchoDestino = document.getElementById("alta-rancho")
        ? document.getElementById("alta-rancho").value
        : state.activeRanchId;
      const categoriaSeleccionada =
        document.getElementById("alta-categoria").value;

      try {
        const res = await registrarEntradaCompleta({
          codigo_barras: codigoInicial,
          nombre: document.getElementById("alta-nombre").value.trim(),
          principio_activo: document
            .getElementById("alta-principio")
            .value.trim(),
          categoria: categoriaSeleccionada,
          unidad_medida: document.getElementById("alta-unidad").value,
          stock_minimo: document.getElementById("alta-minimo").value,
          stock_maximo: document.getElementById("alta-maximo").value,
          costo_unitario: document.getElementById("alta-costo").value,
          id_rancho: ranchoDestino,
          area:
            state.activeAreaFilter !== "TODAS" ? state.activeAreaFilter : null,
          numero_lote: document.getElementById("alta-lote").value.trim(),
          fecha_caducidad:
            document.getElementById("alta-caducidad").value || null,
          ubicacion_anaquel: document
            .getElementById("alta-anaquel")
            .value.trim(),
          cantidad: document.getElementById("alta-cantidad").value,
          id_usuario: state.currentUser.id_usuario,
        });

        if (res.offline) {
          mostrarToast(
            "Guardado offline. Se subirá al recuperar red.",
            "warning",
          );
        } else {
          mostrarToast(
            `Entrada registrada en ${RANCH_NAMES[ranchoDestino] || ranchoDestino}.`,
            "success",
          );
          await actualizarContadorAlertas();
          procesarCodigoEscaneado(codigoInicial, "MANUAL");
        }
      } catch (err) {
        mostrarToast(err.message, "error");
      }
    });

  const btnPlantilla = document.getElementById("btn-descargar-plantilla-csv");
  if (btnPlantilla) {
    btnPlantilla.addEventListener("click", () => {
      descargarExcelEstilizado({
        nombreArchivo: "Plantilla_Carga_VetAlmacen.xlsx",
        hojas: [
          {
            nombreHoja: "Carga_Inventario",
            encabezados: [
              "CODIGO_BARRAS",
              "NOMBRE",
              "PRINCIPIO_ACTIVO",
              "CATEGORIA",
              "UNIDAD_MEDIDA",
              "LOTE",
              "CADUCIDAD_AAAA_MM_DD",
              "CANTIDAD",
              "STOCK_MINIMO",
              "ANAQUEL",
              "COSTO_UNITARIO",
              "STOCK_MAXIMO",
            ],
            filas: [
              [
                "",
                "Penicilina Procainica 100ml",
                "Penicilina G",
                "ANTIBIOTICOS",
                "Frasco 100 ml",
                "L-2026B",
                "2027-08-15",
                15,
                2,
                "Refri 1",
                185.5,
                20,
              ],
              [
                "7501234567890",
                "Sellador Barrera Yodo 20L",
                "Yodo",
                "ORDENA_INSUMOS",
                "Litro",
                "SL-904",
                "2028-01-20",
                20,
                2,
                "Almacén A",
                450.0,
                30,
              ],
            ],
            formatosMoneda: [10],
          },
          {
            nombreHoja: "Guia_Categorias",
            titulo: "GUÍA DE LLENADO - VETALMACÉN",
            subtitulo:
              "Usa estas claves de Categoría y Unidades de Medida en la pestaña Carga_Inventario",
            encabezados: [
              "CLAVE_CATEGORIA",
              "DESCRIPCION",
              "AREA_ASIGNADA",
              "UNIDADES_VALIDAS",
            ],
            filas: CATEGORIAS_ALMACEN.map((c, idx) => [
              c.code,
              c.label,
              c.area,
              UNIDADES_MEDIDA[idx] || "",
            ]),
          },
        ],
      });
    });

    let filasParseadas = [];
    const inputCsv = document.getElementById("input-csv-masivo");
    const btnImportar = document.getElementById("btn-ejecutar-importacion");
    const previewDiv = document.getElementById("preview-csv-masivo");

    inputCsv.addEventListener("change", (ev) => {
      const file = ev.target.files[0];
      if (!file) return;

      const reader = new FileReader();
      reader.onload = (event) => {
        try {
          const data = new Uint8Array(event.target.result);
          const workbook = window.XLSX.read(data, { type: "array" });
          const primeraHoja = workbook.Sheets[workbook.SheetNames[0]];
          const rows = window.XLSX.utils.sheet_to_json(primeraHoja, {
            header: 1,
            raw: false,
          });

          if (rows.length < 2) {
            mostrarToast(
              "El archivo Excel no contiene filas de datos.",
              "warning",
            );
            return;
          }

          filasParseadas = [];
          for (let i = 1; i < rows.length; i++) {
            const cols = (rows[i] || []).map((c) => String(c ?? "").trim());
            if (!cols[1] || !cols[5] || !cols[7]) continue;

            const catExcel =
              cols[3] ||
              (state.activeAreaFilter === "ALMACEN"
                ? "GENERAL"
                : state.activeAreaFilter === "MANTENIMIENTO"
                  ? "REFACCIONES"
                  : "ANTIBIOTICOS");
            filasParseadas.push({
              codigo_barras: cols[0] || `${generarCodigoInterno()}-${i}`,
              nombre: cols[1],
              principio_activo: cols[2] || "",
              categoria: catExcel,
              unidad_medida: cols[4] || "Pieza",
              numero_lote: cols[5],
              fecha_caducidad: cols[6] || null,
              cantidad: Number(cols[7]),
              stock_minimo: Number(cols[8] || 2),
              ubicacion_anaquel: cols[9] || "",
              costo_unitario: Number(
                String(cols[10] || "0").replace(/[^0-9.-]/g, ""),
              ),
              stock_maximo: Number(cols[11] || 0),
            });
          }

          if (!filasParseadas.length) {
            mostrarToast(
              "No se detectaron filas válidas (revisa NOMBRE, LOTE y CANTIDAD).",
              "error",
            );
            btnImportar.classList.add("hidden");
            return;
          }

          btnImportar.classList.remove("hidden");
          btnImportar.textContent = `Subir ${filasParseadas.length} producto(s) al Inventario`;
          previewDiv.innerHTML = `
                        <div class="text-xs text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-xl p-3">
                            ✅ <b>${filasParseadas.length} filas listas</b> desde Excel (ej. <i>${filasParseadas[0].nombre}</i> — Cant: ${filasParseadas[0].cantidad}).
                        </div>
                    `;
        } catch (err) {
          mostrarToast(
            "No se pudo leer el archivo Excel: " + err.message,
            "error",
          );
        }
      };
      reader.readAsArrayBuffer(file);
    });

    btnImportar.addEventListener("click", async () => {
      if (!filasParseadas.length) return;
      const ranchoDestino = document.getElementById("alta-rancho")
        ? document.getElementById("alta-rancho").value
        : state.activeRanchId;

      btnImportar.disabled = true;
      btnImportar.textContent = "Importando...";
      let exitosos = 0;

      for (const item of filasParseadas) {
        try {
          await registrarEntradaCompleta({
            ...item,
            id_rancho: ranchoDestino,
            area:
              state.activeAreaFilter !== "TODAS"
                ? state.activeAreaFilter
                : null,
            motivo_destino: "Importación masiva Excel",
            id_usuario: state.currentUser.id_usuario,
          });
          exitosos++;
        } catch (err) {
          console.error("Error importando fila:", item, err);
        }
      }

      mostrarToast(
        `Se importaron ${exitosos} de ${filasParseadas.length} productos en ${RANCH_NAMES[ranchoDestino]}.`,
        "success",
      );
      await actualizarContadorAlertas();
      cambiarVista("existencias");
    });
  }
}

// ============================================================================
// VISTA 3: EXISTENCIAS + MODO CONTEO RÁPIDO GUIADO POR ESCÁNER
// ============================================================================
async function renderVistaExistencias(container) {
  window.__conteoRapidoActivo = false;
  container.innerHTML = `<p class="text-slate-500 text-sm">Cargando inventario...</p>`;
  const ranchoNombre = RANCH_NAMES[state.activeRanchId] || state.activeRanchId;
  const areaNombre =
    AREA_NAMES[state.activeAreaFilter] || state.activeAreaFilter;
  const esAdmin = state.currentUser && state.currentUser.rol === "ADMIN";

  try {
    const lotes = await obtenerExistenciasRancho(
      state.activeRanchId,
      state.activeAreaFilter,
    );

    if (!lotes.length) {
      container.innerHTML = `<div class="bg-white p-6 rounded-2xl text-center text-slate-400">No hay existencias registradas en ${ranchoNombre} (${areaNombre}).</div>`;
      return;
    }

    const hoy = new Date();
    const filas = lotes
      .map((l) => {
        const prod = l.productos_almacen || {};
        const nombreEscapado = (prod.nombre || "").replace(/"/g, '"');
        let badgeCaducidad = `<span class="text-slate-500">${l.fecha_caducidad || "Sin caducidad"}</span>`;
        if (l.fecha_caducidad) {
          const dias = Math.ceil(
            (new Date(l.fecha_caducidad) - hoy) / (1000 * 60 * 60 * 24),
          );
          if (dias < 0) {
            badgeCaducidad = `<span class="bg-red-100 text-red-700 px-2 py-0.5 rounded font-semibold">Vencido (${l.fecha_caducidad})</span>`;
          } else if (dias <= 30) {
            badgeCaducidad = `<span class="bg-amber-100 text-amber-800 px-2 py-0.5 rounded font-semibold">Próx. (${l.fecha_caducidad})</span>`;
          }
        }

        const badgeArea =
          state.activeAreaFilter === "TODAS"
            ? `<span class="text-[10px] font-bold px-1.5 py-0.5 rounded ${l.area === "ALMACEN" ? "bg-amber-100 text-amber-800" : l.area === "MANTENIMIENTO" ? "bg-blue-100 text-blue-800" : "bg-emerald-100 text-emerald-800"} mr-1">${l.area || "FARMACIA"}</span>`
            : "";

        const btnAdminHtml = esAdmin
          ? `
                      <button type="button" data-lote-id="${l.id_lote_interno}" data-code="${l.codigo_barras}" data-area="${l.area || "FARMACIA"}" data-nombre="${nombreEscapado}" data-actual="${l.existencia_actual}"
                        class="btn-ajustar-lote text-xs bg-amber-100 hover:bg-amber-200 text-amber-900 px-2 py-1 rounded-lg font-semibold">
                        ⚖️ Ajustar
                      </button>
                      <button type="button" data-code="${l.codigo_barras}"
                        class="btn-editar-prod text-xs bg-slate-200 hover:bg-slate-300 text-slate-800 px-2 py-1 rounded-lg font-semibold">
                        ✏️ Editar
                      </button>
                    `
          : "";

        return `
            <tr class="border-b border-slate-100 hover:bg-slate-50" data-cat="${prod.categoria || ""}">
              <td class="py-3 px-4 font-mono text-xs">${l.codigo_barras}</td>
              <td class="py-3 px-4">
                <div class="font-semibold text-slate-800">${badgeArea}${prod.nombre || ""}</div>
                <div class="text-xs text-slate-400">${prod.principio_activo || ""} ${l.ubicacion_anaquel ? `• 📍 ${l.ubicacion_anaquel}` : ""}</div>
              </td>
              <td class="py-3 px-4 text-xs">${l.numero_lote}</td>
              <td class="py-3 px-4 text-xs">${badgeCaducidad}</td>
              <td class="py-3 px-4 font-bold text-emerald-700">${l.existencia_actual} ${prod.unidad_medida || ""}</td>
              <td class="py-3 px-4 text-right whitespace-nowrap space-x-1">
                <button type="button" data-code="${l.codigo_barras}" data-nombre="${nombreEscapado}" data-lote="${l.numero_lote}" data-cad="${l.fecha_caducidad || ""}"
                  class="btn-print-row text-xs bg-slate-800 hover:bg-slate-900 text-white px-2.5 py-1 rounded-lg font-medium">
                  🖨️ Etiqueta
                </button>
                ${btnAdminHtml}
              </td>
            </tr>
          `;
      })
      .join("");

    const categoriasFiltro = CATEGORIAS_ALMACEN.filter(
      (c) =>
        state.activeAreaFilter === "TODAS" || c.area === state.activeAreaFilter,
    );

    const opcionesFiltroCat = [
      `<option value="TODAS">Todas las categorías</option>`,
      ...categoriasFiltro.map(
        (c) => `<option value="${c.code}">${c.label}</option>`,
      ),
    ].join("");

    container.innerHTML = `
        <div id="admin-edit-box" class="mb-4"></div>
        <div class="bg-white rounded-2xl shadow-sm border border-slate-200 overflow-hidden">
          <div class="p-4 border-b border-slate-100 flex flex-col md:flex-row md:items-center justify-between gap-3">
            <div>
                <h2 class="font-bold text-slate-800">Existencias por Lote — ${ranchoNombre}</h2>
                <span class="text-xs text-slate-500">${areaNombre} • ${lotes.length} lotes activos</span>
            </div>
            <div class="flex flex-wrap items-center gap-2">
                <button type="button" id="btn-iniciar-conteo-rapido" class="bg-amber-500 hover:bg-amber-600 text-slate-950 text-xs font-bold px-3.5 py-1.5 rounded-xl">
                    📋 Conteo Rápido (Escáner)
                </button>
                <input id="filtro-existencias-txt" type="text" placeholder="Buscar producto, lote o anaquel..."
                    class="rounded-xl border border-slate-300 px-3 py-1.5 text-xs focus:border-emerald-600 focus:outline-none" />
                <select id="filtro-existencias-cat" class="rounded-xl border border-slate-300 px-3 py-1.5 text-xs">
                    ${opcionesFiltroCat}
                </select>
            </div>
          </div>
          <div class="overflow-x-auto">
            <table class="w-full text-left text-sm">
              <thead class="bg-slate-50 text-xs uppercase text-slate-500">
                <tr>
                  <th class="py-3 px-4">Código</th>
                  <th class="py-3 px-4">Producto / Ubicación</th>
                  <th class="py-3 px-4">Lote</th>
                  <th class="py-3 px-4">Caducidad</th>
                  <th class="py-3 px-4">Existencia</th>
                  <th class="py-3 px-4 text-right">Acciones</th>
                </tr>
              </thead>
              <tbody id="tbody-existencias">${filas}</tbody>
            </table>
          </div>
        </div>
      `;

    document
      .getElementById("btn-iniciar-conteo-rapido")
      .addEventListener("click", () => {
        renderModoConteoRapido(container, lotes);
      });

    const filtrarTabla = () => {
      const q = document
        .getElementById("filtro-existencias-txt")
        .value.toLowerCase()
        .trim();
      const cat = document.getElementById("filtro-existencias-cat").value;
      document.querySelectorAll("#tbody-existencias tr").forEach((tr) => {
        const matchTxt = tr.textContent.toLowerCase().includes(q);
        const matchCat = cat === "TODAS" || tr.dataset.cat === cat;
        tr.style.display = matchTxt && matchCat ? "" : "none";
      });
    };
    document
      .getElementById("filtro-existencias-txt")
      .addEventListener("input", filtrarTabla);
    document
      .getElementById("filtro-existencias-cat")
      .addEventListener("change", filtrarTabla);

    container.querySelectorAll(".btn-print-row").forEach((btn) => {
      btn.addEventListener("click", () => {
        const sub = [
          btn.dataset.lote ? `Lote: ${btn.dataset.lote}` : "",
          btn.dataset.cad ? `Cad: ${btn.dataset.cad}` : "",
        ]
          .filter(Boolean)
          .join(" • ");
        imprimirEtiquetaCodigo(btn.dataset.code, btn.dataset.nombre, sub);
      });
    });

    if (esAdmin) {
      container.querySelectorAll(".btn-ajustar-lote").forEach((btn) => {
        btn.addEventListener("click", async () => {
          const actual = btn.dataset.actual;
          const nuevaStr = prompt(
            `AJUSTE FÍSICO ADMIN\nProducto: ${btn.dataset.nombre}\nExistencia en sistema: ${actual}\n\nEscribe la cantidad física real:`,
            actual,
          );
          if (nuevaStr === null || nuevaStr.trim() === "") return;

          const nuevaNum = Number(nuevaStr);
          if (isNaN(nuevaNum) || nuevaNum < 0) {
            mostrarToast("Cantidad inválida.", "error");
            return;
          }

          const motivo = prompt(
            "Motivo del ajuste (ej. Conteo físico mensual / Frasco roto):",
            "Conteo físico",
          );
          try {
            await ajustarStockLoteAdmin({
              id_lote_interno: btn.dataset.loteId,
              codigo_barras: btn.dataset.code,
              id_rancho: state.activeRanchId,
              area: btn.dataset.area || "FARMACIA",
              existencia_anterior: actual,
              existencia_nueva: nuevaNum,
              motivo: motivo || "Conteo físico",
              id_usuario: state.currentUser.id_usuario,
            });
            mostrarToast(
              "Inventario ajustado y registrado en Kardex.",
              "success",
            );
            await actualizarContadorAlertas();
            renderVistaExistencias(container);
          } catch (err) {
            mostrarToast(err.message, "error");
          }
        });
      });

      container.querySelectorAll(".btn-editar-prod").forEach((btn) => {
        btn.addEventListener("click", async () => {
          const prod = await buscarProductoPorCodigo(
            btn.dataset.code,
            state.activeRanchId,
            "TODAS",
          );
          if (!prod) return;

          const editBox = document.getElementById("admin-edit-box");
          editBox.innerHTML = `
                        <form id="form-admin-edit-prod" class="bg-amber-50 border border-amber-300 p-4 rounded-2xl space-y-3">
                            <div class="flex justify-between items-center">
                                <h3 class="font-bold text-sm text-amber-950">✏️ Editar Ficha de Catálogo (${prod.codigo_barras})</h3>
                                <button type="button" id="btn-cancel-edit" class="text-xs text-slate-600 hover:underline">Cerrar</button>
                            </div>
                            <div class="grid grid-cols-1 md:grid-cols-6 gap-3">
                                <div>
                                    <label class="block text-[11px] font-semibold text-slate-600 mb-1">Nombre Comercial</label>
                                    <input id="edit-nombre" type="text" required value="${prod.nombre}" class="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs" />
                                </div>
                                <div>
                                    <label class="block text-[11px] font-semibold text-slate-600 mb-1">Principio Activo</label>
                                    <input id="edit-principio" type="text" value="${prod.principio_activo || ""}" class="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs" />
                                </div>
                                <div>
                                    <label class="block text-[11px] font-semibold text-slate-600 mb-1">Categoría</label>
                                    <select id="edit-cat" class="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs">
                                        ${CATEGORIAS_ALMACEN.map((c) => `<option value="${c.code}" ${prod.categoria === c.code ? "selected" : ""}>${c.label}</option>`).join("")}
                                    </select>
                                </div>
                                <div>
                                    <label class="block text-[11px] font-semibold text-slate-600 mb-1">Stock Mínimo (${prod.unidad_medida})</label>
                                    <input id="edit-min" type="number" step="0.01" min="0" value="${prod.stock_minimo}" class="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs" />
                                </div>
                                <div>
                                    <label class="block text-[11px] font-semibold text-slate-600 mb-1">Stock Máximo (${prod.unidad_medida})</label>
                                    <input id="edit-max" type="number" step="0.01" min="0" value="${prod.stock_maximo || 0}" class="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs" />
                                </div>
                                <div>
                                    <label class="block text-[11px] font-semibold text-slate-600 mb-1">Costo Unitario ($)</label>
                                    <input id="edit-costo" type="number" step="0.01" min="0" value="${prod.costo_unitario || 0}" class="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs" />
                                </div>
                            </div>
                            <button type="submit" class="bg-slate-900 hover:bg-emerald-700 text-white text-xs font-semibold px-4 py-2 rounded-xl">
                                Guardar Cambios en Catálogo
                            </button>
                        </form>
                    `;

          document.getElementById("btn-cancel-edit").onclick = () =>
            (editBox.innerHTML = "");
          document.getElementById("form-admin-edit-prod").onsubmit = async (
            ev,
          ) => {
            ev.preventDefault();
            try {
              await actualizarProductoCatalogo(prod.codigo_barras, {
                nombre: document.getElementById("edit-nombre").value.trim(),
                principio_activo: document
                  .getElementById("edit-principio")
                  .value.trim(),
                categoria: document.getElementById("edit-cat").value,
                unidad_medida: prod.unidad_medida,
                stock_minimo: document.getElementById("edit-min").value,
                stock_maximo: document.getElementById("edit-max").value,
                costo_unitario: document.getElementById("edit-costo").value,
              });
              mostrarToast("Producto actualizado correctamente.", "success");
              await actualizarContadorAlertas();
              renderVistaExistencias(container);
            } catch (err) {
              mostrarToast(err.message, "error");
            }
          };
        });
      });
    }
  } catch (err) {
    container.innerHTML = `<div class="bg-red-50 border border-red-200 text-red-700 p-4 rounded-xl text-sm">Error al cargar existencias: ${err.message}</div>`;
  }
}

// ============================================================================
// SUB-VISTA: MODO CONTEO RÁPIDO DE INVENTARIO FÍSICO (GUIADO POR ESCÁNER)
// ============================================================================
function renderModoConteoRapido(container, lotesRancho) {
  window.__conteoRapidoActivo = true;
  const ranchoNombre = RANCH_NAMES[state.activeRanchId] || state.activeRanchId;
  const esAdmin = state.currentUser && state.currentUser.rol === "ADMIN";

  const conteoMap = new Map(
    lotesRancho.map((l) => [
      l.id_lote_interno,
      {
        ...l,
        fisico: null,
      },
    ]),
  );

  const pintarTablaConteo = () => {
    const tbody = document.getElementById("tbody-conteo-rapido");
    if (!tbody) return;

    let contados = 0;
    let conDiferencia = 0;

    const filasHtml = Array.from(conteoMap.values())
      .map((item) => {
        const prod = item.productos_almacen || {};
        const sis = Number(item.existencia_actual);
        const fis = item.fisico;
        const fueContado = fis !== null;
        if (fueContado) contados++;

        const diff = fueContado ? fis - sis : 0;
        if (fueContado && diff !== 0) conDiferencia++;

        let badgeDiff = `<span class="text-slate-400 text-[11px]">Pendiente</span>`;
        if (fueContado) {
          if (diff === 0)
            badgeDiff = `<span class="bg-emerald-100 text-emerald-800 px-2 py-0.5 rounded font-bold text-[11px]">✓ Cuadrado</span>`;
          else if (diff > 0)
            badgeDiff = `<span class="bg-blue-100 text-blue-800 px-2 py-0.5 rounded font-bold text-[11px]">+${diff} sobrante</span>`;
          else
            badgeDiff = `<span class="bg-red-100 text-red-700 px-2 py-0.5 rounded font-bold text-[11px]">${diff} faltante</span>`;
        }

        return `
                <tr class="border-b border-slate-100 ${fueContado ? "bg-emerald-50/30" : ""} text-xs">
                    <td class="py-2.5 px-3 font-mono">${item.codigo_barras}</td>
                    <td class="py-2.5 px-3">
                        <div class="font-bold text-slate-800">${prod.nombre || ""}</div>
                        <div class="text-[11px] text-slate-400">Lote: ${item.numero_lote} ${item.ubicacion_anaquel ? `• ${item.ubicacion_anaquel}` : ""}</div>
                    </td>
                    <td class="py-2.5 px-3 text-center font-semibold text-slate-700">${sis}</td>
                    <td class="py-2.5 px-3 text-center">
                        <input type="number" step="0.01" min="0" data-lote-id="${item.id_lote_interno}"
                            value="${fueContado ? fis : ""}" placeholder="0"
                            class="input-fisico-conteo w-20 text-center rounded-lg border ${fueContado ? "border-emerald-500 font-bold" : "border-slate-300"} px-2 py-1 text-xs" />
                    </td>
                    <td class="py-2.5 px-3 text-center">${badgeDiff}</td>
                </tr>`;
      })
      .join("");

    tbody.innerHTML = filasHtml;
    document.getElementById("resumen-conteo-progreso").textContent =
      `${contados} de ${conteoMap.size} lotes contados • ${conDiferencia} con diferencia`;

    const btnAplicar = document.getElementById("btn-aplicar-ajustes-conteo");
    if (btnAplicar) {
      btnAplicar.disabled = conDiferencia === 0;
      btnAplicar.textContent = `⚖️ Aplicar ${conDiferencia} Ajuste(s) al Inventario`;
    }

    tbody.querySelectorAll(".input-fisico-conteo").forEach((inp) => {
      inp.addEventListener("change", (e) => {
        const id = Number(e.target.dataset.loteId);
        const val = e.target.value.trim();
        const reg = conteoMap.get(id);
        if (reg) {
          reg.fisico = val === "" ? null : Number(val);
          pintarTablaConteo();
        }
      });
    });
  };

  window.__registrarEscaneoConteo = async (codigo) => {
    const coincidencias = Array.from(conteoMap.values()).filter(
      (l) => l.codigo_barras === codigo.trim(),
    );
    if (!coincidencias.length) {
      mostrarToast(
        `El código ${codigo} no tiene lotes activos en ${ranchoNombre}.`,
        "warning",
      );
      return;
    }

    const target = coincidencias[0];
    target.fisico = (target.fisico === null ? 0 : target.fisico) + 1;
    const prod = target.productos_almacen || {};
    mostrarToast(
      `+1 ${prod.nombre || codigo} (Lote ${target.numero_lote}) → Físico: ${target.fisico}`,
      "success",
    );
    pintarTablaConteo();
  };

  container.innerHTML = `
    <div class="space-y-4">
        <div class="bg-slate-900 text-white p-5 rounded-2xl shadow-sm flex flex-col md:flex-row md:items-center justify-between gap-4">
            <div>
                <div class="flex items-center gap-2">
                    <span class="bg-amber-400 text-slate-950 text-[10px] font-extrabold px-2 py-0.5 rounded-full uppercase">Escáner Activo</span>
                    <h2 class="font-bold text-lg">📋 Conteo Rápido de Inventario Físico — ${ranchoNombre}</h2>
                </div>
                <p class="text-xs text-slate-300 mt-1">Pistolea cada frasco o caja para sumar +1 automático, o escribe la cantidad física directa en la tabla.</p>
                <div id="resumen-conteo-progreso" class="text-xs text-emerald-400 font-semibold mt-2"></div>
            </div>
            <div class="flex flex-wrap gap-2">
                <button type="button" id="btn-cam-conteo" class="bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold px-3.5 py-2.5 rounded-xl">
                    📷 Cámara
                </button>
                ${
                  esAdmin
                    ? `<button type="button" id="btn-aplicar-ajustes-conteo" disabled class="bg-amber-400 hover:bg-amber-300 disabled:bg-slate-700 disabled:text-slate-400 text-slate-950 text-xs font-bold px-4 py-2.5 rounded-xl">
                            ⚖️ Aplicar 0 Ajuste(s) al Inventario
                           </button>`
                    : ""
                }
                <button type="button" id="btn-salir-conteo" class="bg-slate-700 hover:bg-slate-600 text-white text-xs font-semibold px-3.5 py-2.5 rounded-xl">
                    Salir del Conteo
                </button>
            </div>
        </div>

        <div id="reader-conteo" class="hidden w-full max-w-md mx-auto overflow-hidden rounded-xl bg-slate-900"></div>

        <div class="bg-white rounded-2xl shadow-sm border border-slate-200 overflow-hidden">
            <div class="overflow-x-auto">
                <table class="w-full text-left">
                    <thead class="bg-slate-50 text-[11px] uppercase text-slate-500">
                        <tr>
                            <th class="py-3 px-3">Código</th>
                            <th class="py-3 px-3">Producto / Lote</th>
                            <th class="py-3 px-3 text-center">Sistema</th>
                            <th class="py-3 px-3 text-center">Conteo Físico</th>
                            <th class="py-3 px-3 text-center">Diferencia</th>
                        </tr>
                    </thead>
                    <tbody id="tbody-conteo-rapido"></tbody>
                </table>
            </div>
        </div>
    </div>
    `;

  pintarTablaConteo();

  const btnCamConteo = document.getElementById("btn-cam-conteo");
  btnCamConteo.addEventListener("click", async () => {
    const box = document.getElementById("reader-conteo");
    if (scanner.isCameraRunning) {
      await scanner.stopCamera();
      box.classList.add("hidden");
      btnCamConteo.textContent = "📷 Cámara";
    } else {
      try {
        box.classList.remove("hidden");
        await scanner.startCamera("reader-conteo");
        btnCamConteo.textContent = "Detener Cámara";
      } catch (err) {
        mostrarToast(err.message, "error");
      }
    }
  });

  document
    .getElementById("btn-salir-conteo")
    .addEventListener("click", async () => {
      window.__conteoRapidoActivo = false;
      if (scanner && scanner.isCameraRunning) await scanner.stopCamera();
      renderVistaExistencias(container);
    });

  const btnAplicar = document.getElementById("btn-aplicar-ajustes-conteo");
  if (btnAplicar) {
    btnAplicar.addEventListener("click", async () => {
      const pendientesAjuste = Array.from(conteoMap.values()).filter(
        (item) =>
          item.fisico !== null &&
          Number(item.fisico) !== Number(item.existencia_actual),
      );
      if (!pendientesAjuste.length) return;

      if (
        !confirm(
          `¿Confirmas aplicar ${pendientesAjuste.length} ajuste(s) físico(s) al inventario y registrarlos en Kardex?`,
        )
      ) {
        return;
      }

      btnAplicar.disabled = true;
      btnAplicar.textContent = "Aplicando ajustes...";

      for (const item of pendientesAjuste) {
        await ajustarStockLoteAdmin({
          id_lote_interno: item.id_lote_interno,
          codigo_barras: item.codigo_barras,
          id_rancho: state.activeRanchId,
          area: item.area || "FARMACIA",
          existencia_anterior: item.existencia_actual,
          existencia_nueva: item.fisico,
          motivo: "Conteo rápido con escáner",
          id_usuario: state.currentUser.id_usuario,
        });
      }

      window.__conteoRapidoActivo = false;
      if (scanner && scanner.isCameraRunning) await scanner.stopCamera();
      mostrarToast(
        `Se aplicaron ${pendientesAjuste.length} ajuste(s) correctamente.`,
        "success",
      );
      await actualizarContadorAlertas();
      renderVistaExistencias(container);
    });
  }
}

// ============================================================================
// VISTA 4: KARDEX / HISTORIAL DE MOVIMIENTOS Y AUDITORÍA
// ============================================================================
async function renderVistaKardex(container) {
  container.innerHTML = `<p class="text-slate-500 text-sm">Cargando historial de movimientos...</p>`;
  const ranchoNombre = RANCH_NAMES[state.activeRanchId] || state.activeRanchId;
  const areaNombre =
    AREA_NAMES[state.activeAreaFilter] || state.activeAreaFilter;

  try {
    const movs = await obtenerHistorialKardex(
      state.activeRanchId,
      150,
      state.activeAreaFilter,
    );

    const badgeTipo = (t) => {
      if (t === "ENTRADA")
        return `<span class="bg-emerald-100 text-emerald-800 px-2 py-0.5 rounded font-bold text-[11px]">ENTRADA</span>`;
      if (t === "SALIDA")
        return `<span class="bg-blue-100 text-blue-800 px-2 py-0.5 rounded font-bold text-[11px]">SALIDA</span>`;
      if (t === "MERMA")
        return `<span class="bg-red-100 text-red-800 px-2 py-0.5 rounded font-bold text-[11px]">MERMA</span>`;
      return `<span class="bg-amber-100 text-amber-900 px-2 py-0.5 rounded font-bold text-[11px]">${t}</span>`;
    };

    const filas = movs
      .map((m) => {
        const prod = m.productos_almacen || {};
        const lote = m.inventario_lotes || {};
        const valorMov =
          Number(m.cantidad || 0) * Number(prod.costo_unitario || 0);
        const fechaFmt = new Date(m.fecha_movimiento).toLocaleString("es-MX", {
          day: "2-digit",
          month: "2-digit",
          year: "2-digit",
          hour: "2-digit",
          minute: "2-digit",
        });

        return `
                <tr class="border-b border-slate-100 hover:bg-slate-50 text-xs" data-tipo="${m.tipo_movimiento}">
                    <td class="py-3 px-4 whitespace-nowrap text-slate-500">${fechaFmt}</td>
                    <td class="py-3 px-4">${badgeTipo(m.tipo_movimiento)}</td>
                    <td class="py-3 px-4">
                        <div class="font-semibold text-slate-800">${prod.nombre || m.codigo_barras}</div>
                        <div class="text-[11px] text-slate-400">Lote: ${lote.numero_lote || "N/A"} ${state.activeAreaFilter === "TODAS" ? `• ${m.area || "FARMACIA"}` : ""}</div>
                    </td>
                    <td class="py-3 px-4 font-bold text-slate-900">${m.cantidad} ${prod.unidad_medida || ""}</td>
                    <td class="py-3 px-4 text-slate-600">${valorMov > 0 ? formatoMoneda(valorMov) : "-"}</td>
                    <td class="py-3 px-4 text-slate-600">${m.motivo_destino || "-"}</td>
                    <td class="py-3 px-4 font-mono text-[11px] text-slate-500">${m.id_usuario}</td>
                </tr>`;
      })
      .join("");

    container.innerHTML = `
        <div class="bg-white rounded-2xl shadow-sm border border-slate-200 overflow-hidden">
            <div class="p-4 border-b border-slate-100 flex flex-col md:flex-row md:items-center justify-between gap-3">
                <div>
                    <h2 class="font-bold text-slate-800">📜 Kardex de Movimientos — ${ranchoNombre}</h2>
                    <span class="text-xs text-slate-500">${areaNombre} • Últimos ${movs.length} movimientos registrados</span>
                </div>
                <div class="flex flex-wrap gap-2">
                    <input id="filtro-kardex-txt" type="text" placeholder="Buscar producto, folio VALE, vaca, médico o usuario..."
                        class="rounded-xl border border-slate-300 px-3 py-1.5 text-xs focus:border-emerald-600 focus:outline-none" />
                    <select id="filtro-kardex-tipo" class="rounded-xl border border-slate-300 px-3 py-1.5 text-xs">
                        <option value="TODOS">Todos los tipos</option>
                        <option value="ENTRADA">Entradas</option>
                        <option value="SALIDA">Salidas / Traspasos</option>
                        <option value="MERMA">Mermas</option>
                        <option value="AJUSTE">Ajustes Admin</option>
                    </select>
                </div>
            </div>
            <div class="overflow-x-auto">
                <table class="w-full text-left">
                    <thead class="bg-slate-50 text-[11px] uppercase text-slate-500">
                        <tr>
                            <th class="py-3 px-4">Fecha / Hora</th>
                            <th class="py-3 px-4">Tipo</th>
                            <th class="py-3 px-4">Producto / Lote</th>
                            <th class="py-3 px-4">Cantidad</th>
                            <th class="py-3 px-4">Valor Est.</th>
                            <th class="py-3 px-4">Destino / Motivo</th>
                            <th class="py-3 px-4">Usuario</th>
                        </tr>
                    </thead>
                    <tbody id="tbody-kardex">
                        ${filas || '<tr><td colspan="7" class="p-6 text-center text-slate-400 text-sm">Aún no hay movimientos registrados en esta área.</td></tr>'}
                    </tbody>
                </table>
            </div>
        </div>
        `;

    const filtrarKardex = () => {
      const q = document
        .getElementById("filtro-kardex-txt")
        .value.toLowerCase()
        .trim();
      const tipo = document.getElementById("filtro-kardex-tipo").value;
      document.querySelectorAll("#tbody-kardex tr").forEach((tr) => {
        const matchTxt = tr.textContent.toLowerCase().includes(q);
        const matchTipo = tipo === "TODOS" || tr.dataset.tipo === tipo;
        tr.style.display = matchTxt && matchTipo ? "" : "none";
      });
    };
    document
      .getElementById("filtro-kardex-txt")
      .addEventListener("input", filtrarKardex);
    document
      .getElementById("filtro-kardex-tipo")
      .addEventListener("change", filtrarKardex);
  } catch (err) {
    container.innerHTML = `<div class="bg-red-50 text-red-600 p-4 rounded-xl text-sm">Error al cargar Kardex: ${err.message}</div>`;
  }
}

// ============================================================================
// VISTA 5: ALERTAS DE BAJO STOCK Y CADUCIDADES (DESCARGA EXCEL DE PEDIDO)
// ============================================================================
async function renderVistaAlertas(container) {
  container.innerHTML = `<p class="text-slate-500 text-sm">Analizando existencias y caducidades...</p>`;
  const { bajoStock, caducidades } = await obtenerAlertasRancho(
    state.activeRanchId,
    state.activeAreaFilter,
  );
  const ranchoNombre = RANCH_NAMES[state.activeRanchId] || state.activeRanchId;
  const areaNombre =
    AREA_NAMES[state.activeAreaFilter] || state.activeAreaFilter;

  const htmlBajoStock = bajoStock.length
    ? bajoStock
        .map((p) => {
          const maxNum = Number(p.stock_maximo || 0);
          const pedirNum = Number(p.cantidad_pedir || 0);
          const urlIndiv = generarUrlWhatsappReorden(p, p.stock_total);

          return `
          <div class="p-3.5 border border-red-200 bg-red-50/60 rounded-xl flex items-center justify-between gap-3">
            <div>
              <div class="font-bold text-slate-900 text-sm">${p.nombre}</div>
              <div class="text-xs text-slate-500 font-mono">
                ${p.codigo_barras} • Mín: ${p.stock_minimo}${maxNum > 0 ? ` • Máx: ${maxNum}` : ""} ${p.unidad_medida}
              </div>
              ${
                pedirNum > 0
                  ? `<div class="mt-1 inline-block text-xs font-extrabold text-emerald-800 bg-emerald-100 px-2 py-0.5 rounded-md">
                      📦 Pedir para llegar a Máx: ${pedirNum} ${p.unidad_medida}
                    </div>`
                  : ""
              }
            </div>
            <div class="text-right space-y-1">
              <span class="text-base font-extrabold text-red-600 block">${p.stock_total} ${p.unidad_medida}</span>
              <div class="flex items-center justify-end gap-2">
                <a href="${urlIndiv}" target="_blank" rel="noopener"
                  class="text-[11px] bg-green-600 hover:bg-green-700 text-white font-semibold px-2 py-1 rounded-md">
                  📲 Pedir
                </a>
                <button data-code="${p.codigo_barras}" class="btn-ir-producto text-xs text-emerald-700 font-semibold hover:underline">
                  + Surtir
                </button>
              </div>
            </div>
          </div>`;
        })
        .join("")
    : `<p class="text-sm text-slate-400">Todo el catálogo activo de esta área está por encima del stock mínimo.</p>`;

  const htmlCaducidades = caducidades.length
    ? caducidades
        .map((l) => {
          const vencido = l.dias_restantes < 0;
          return `
            <div class="p-3.5 border ${vencido ? "border-red-300 bg-red-50" : "border-amber-200 bg-amber-50/60"} rounded-xl flex items-center justify-between gap-3">
              <div>
                <div class="font-bold text-slate-900 text-sm">${l.nombre_producto}</div>
                <div class="text-xs text-slate-600">Lote: <b>${l.numero_lote}</b> • Existencia: ${l.existencia_actual} ${l.unidad_medida}</div>
              </div>
              <div class="text-right">
                <span class="text-xs font-bold px-2.5 py-1 rounded-full ${vencido ? "bg-red-600 text-white" : "bg-amber-500 text-slate-900"}">
                  ${vencido ? `Vencido (${l.fecha_caducidad})` : `Vence en ${l.dias_restantes} d (${l.fecha_caducidad})`}
                </span>
                <button data-code="${l.codigo_barras}" class="btn-ir-producto block ml-auto text-xs text-slate-700 font-semibold hover:underline mt-1">
                  Dar salida / merma
                </button>
              </div>
            </div>`;
        })
        .join("")
    : `<p class="text-sm text-slate-400">No hay lotes vencidos ni próximos a caducar en los próximos 30 días.</p>`;

  container.innerHTML = `
    <div class="space-y-6">
      <div class="bg-white p-5 rounded-2xl shadow-sm border border-slate-200 space-y-4">
        <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-100 pb-3">
          <div>
            <h2 class="font-bold text-lg text-slate-800">🚨 Productos con Bajo Stock — ${ranchoNombre}</h2>
            <p class="text-xs text-slate-500">${areaNombre} • Alertas en mínimo real con cálculo de reposición al máximo.</p>
          </div>
          ${
            bajoStock.length
              ? `<button type="button" id="btn-descargar-excel-faltantes"
                  class="inline-flex items-center justify-center gap-2 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold px-4 py-2.5 rounded-xl shadow-xs cursor-pointer transition">
                  📊 Descargar Excel de Pedido (${bajoStock.length})
                </button>`
              : ""
          }
        </div>
        <div class="grid grid-cols-1 md:grid-cols-2 gap-3">${htmlBajoStock}</div>
      </div>

      <div class="bg-white p-5 rounded-2xl shadow-sm border border-slate-200 space-y-4">
        <div class="border-b border-slate-100 pb-3">
          <h2 class="font-bold text-lg text-slate-800">⏳ Alertas de Caducidad (Próximos 30 días)</h2>
          <p class="text-xs text-slate-500">Lotes prioritarios para usar o dar de baja por merma.</p>
        </div>
        <div class="grid grid-cols-1 md:grid-cols-2 gap-3">${htmlCaducidades}</div>
      </div>
    </div>
  `;

  document
    .getElementById("btn-descargar-excel-faltantes")
    ?.addEventListener("click", () => {
      exportarExcelFaltantesCompras({
        bajoStock,
        ranchoNombre,
        areaNombre,
        ranchoCode: state.activeRanchId,
      });
    });

  container.querySelectorAll(".btn-ir-producto").forEach((btn) => {
    btn.addEventListener("click", () =>
      procesarCodigoEscaneado(btn.dataset.code, "MANUAL"),
    );
  });
}

// ============================================================================
// VISTA 6: EXPORTACIÓN EXCEL (.XLSX) CON HOJAS SEPARADAS POR CORRAL Y COLA OFFLINE
// ============================================================================
async function renderVistaSincronizacion(container) {
  const pendientes = await obtenerMovimientosPendientes(
    state.activeRanchId,
    state.activeAreaFilter,
  );
  const offlineCount = cargarColaOffline().length;
  const ranchoNombre = RANCH_NAMES[state.activeRanchId] || state.activeRanchId;
  const areaNombre =
    AREA_NAMES[state.activeAreaFilter] || state.activeAreaFilter;

  container.innerHTML = `
    <div class="space-y-4">
      ${
        offlineCount > 0
          ? `<div class="bg-amber-50 border border-amber-200 p-4 rounded-2xl flex items-center justify-between">
              <span class="text-sm text-amber-800">Tienes <b>${offlineCount}</b> movimiento(s) guardados localmente sin subir a Supabase.</span>
              <button id="btn-sync-offline-now" class="bg-amber-600 text-white text-xs font-semibold px-4 py-2 rounded-xl">Subir ahora</button>
            </div>`
          : ""
      }

      <div class="bg-white p-6 rounded-2xl shadow-sm border border-slate-200 flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <h2 class="font-bold text-lg text-slate-800">Exportar Reporte Excel — ${ranchoNombre}</h2>
          <p class="text-sm text-slate-500">${areaNombre} • Descarga los movimientos (con hojas separadas para <b>Secado</b>, <b>Hospital</b>, <b>Paridas</b>, <b>Frescas</b> y <b>Crianza</b>) junto con el corte actual de existencias.</p>
        </div>
        <button id="btn-exportar-csv"
          class="bg-emerald-600 hover:bg-emerald-700 text-white font-semibold px-5 py-3 rounded-xl text-sm">
          📊 Descargar Excel (${pendientes.length} mov. pendientes)
        </button>
      </div>
    </div>
  `;

  const btnSync = document.getElementById("btn-sync-offline-now");
  if (btnSync) {
    btnSync.addEventListener("click", intentarSincronizarOffline);
  }

  const btnExportar = document.getElementById("btn-exportar-csv");
  if (btnExportar) {
    btnExportar.addEventListener("click", async () => {
      const lotesActuales = await obtenerExistenciasRancho(
        state.activeRanchId,
        state.activeAreaFilter,
      );

      const filasMovs = pendientes.map((m) => {
        const prod = m.productos_almacen || {};
        const lote = m.inventario_lotes || {};
        return [
          m.id_movimiento,
          ranchoNombre,
          m.area || "FARMACIA",
          new Date(m.fecha_movimiento).toLocaleString("es-MX"),
          m.tipo_movimiento,
          m.codigo_barras,
          prod.nombre || "",
          lote.numero_lote || "",
          lote.fecha_caducidad || "N/A",
          Number(m.cantidad),
          m.motivo_destino || "",
          m.id_usuario,
        ];
      });

      const filasStock = lotesActuales.map((l) => {
        const prod = l.productos_almacen || {};
        const costo = Number(prod.costo_unitario || 0);
        const cant = Number(l.existencia_actual || 0);
        return [
          l.codigo_barras,
          l.area || "FARMACIA",
          prod.nombre || "",
          prod.principio_activo || "",
          prod.categoria || "",
          l.numero_lote,
          l.fecha_caducidad || "N/A",
          l.ubicacion_anaquel || "",
          cant,
          prod.unidad_medida || "",
          costo,
          cant * costo,
        ];
      });

      const encabezadosMovs = [
        "ID",
        "Rancho",
        "Área",
        "Fecha",
        "Tipo",
        "Código",
        "Producto",
        "Lote",
        "Caducidad",
        "Cantidad",
        "Destino / Vacas / Médico / Protocolo o Vacuna",
        "Usuario",
      ];

      const filtrarPorCorral = (corral) =>
        filasMovs.filter((f) => {
          const destLimpio = String(f[10] || "")
            .replace(/^\[[^\]]+\]\s*/, "")
            .toUpperCase()
            .trim();
          return destLimpio.startsWith(corral);
        });

      const hojasCorrales = CORRALES_VACUNAS.map((corral) => {
        const filasCorral = filtrarPorCorral(corral);
        return {
          nombreHoja: `Hoja_${corral}`,
          titulo: `HOJA DE SALIDAS Y TRATAMIENTOS - ${corral} (${ranchoNombre.toUpperCase()})`,
          subtitulo: `Usuario: ${state.currentUser.nombre} • Registros en ${corral}: ${filasCorral.length}`,
          encabezados: encabezadosMovs,
          filas: filasCorral.length
            ? filasCorral
            : [
                [
                  "-",
                  ranchoNombre,
                  "FARMACIA",
                  "-",
                  "SIN MOVIMIENTOS",
                  "-",
                  "-",
                  "-",
                  "-",
                  0,
                  corral,
                  "-",
                ],
              ],
        };
      });

      descargarExcelEstilizado({
        nombreArchivo: `VetAlmacen_${state.activeRanchId}_${state.activeAreaFilter}_${new Date().toISOString().slice(0, 10)}.xlsx`,
        hojas: [
          {
            nombreHoja: "Movimientos",
            titulo: `REPORTE GENERAL DE MOVIMIENTOS - ${ranchoNombre.toUpperCase()} (${state.activeAreaFilter})`,
            subtitulo: `Usuario: ${state.currentUser.nombre} • Movimientos exportados: ${pendientes.length}`,
            encabezados: encabezadosMovs,
            filas: filasMovs.length
              ? filasMovs
              : [
                  [
                    "-",
                    ranchoNombre,
                    state.activeAreaFilter,
                    "-",
                    "SIN PENDIENTES",
                    "-",
                    "-",
                    "-",
                    "-",
                    0,
                    "-",
                    "-",
                  ],
                ],
          },
          ...hojasCorrales,
          {
            nombreHoja: "Existencias_Corte",
            titulo: `INVENTARIO ACTUAL - ${ranchoNombre.toUpperCase()} (${state.activeAreaFilter})`,
            subtitulo: `Corte de existencias al ${new Date().toLocaleString("es-MX")}`,
            encabezados: [
              "Código",
              "Área",
              "Producto",
              "Principio Activo",
              "Categoría",
              "Lote",
              "Caducidad",
              "Anaquel",
              "Existencia",
              "Unidad",
              "Costo Unit.",
              "Valor Total",
            ],
            filas: filasStock,
            formatosMoneda: [10, 11],
          },
        ],
      });

      if (pendientes.length > 0) {
        await marcarMovimientosExportados(
          pendientes.map((m) => m.id_movimiento),
        );
        mostrarToast(
          "Excel generado con hojas separadas y movimientos marcados como exportados.",
          "success",
        );
        renderVistaSincronizacion(container);
      } else {
        mostrarToast("Excel de existencias descargado.", "success");
      }
    });
  }
}

// ============================================================================
// VISTA 7 (ADMIN): TABLERO GLOBAL + DASHBOARD DE CONSUMO Y COSTOS
// ============================================================================
async function renderVistaGlobalAdmin(container) {
  container.innerHTML = `<p class="text-slate-500 text-sm">Consolidando inventarios, consumo y costos de los 4 ranchos...</p>`;

  try {
    const { productos, lotes, movsRecientes } =
      await obtenerResumenGlobalRanchos();
    const ranchKeys = Object.keys(RANCH_NAMES);
    const hoy = new Date();
    const mapaProd = new Map(productos.map((p) => [p.codigo_barras, p]));

    let valorInventarioGlobal = 0;
    let valorFarmaciaGlobal = 0;
    let valorAlmacenGlobal = 0;
    let gastoConsumo30d = 0;
    let perdidaMerma30d = 0;
    const consumoPorArea = {};
    const rankingProductos = {};

    for (const l of lotes) {
      const p = mapaProd.get(l.codigo_barras);
      const importe =
        Number(l.existencia_actual) * Number(p ? p.costo_unitario || 0 : 0);
      valorInventarioGlobal += importe;
      if ((l.area || "FARMACIA") === "ALMACEN") valorAlmacenGlobal += importe;
      else valorFarmaciaGlobal += importe;
    }

    for (const m of movsRecientes) {
      const p = mapaProd.get(m.codigo_barras);
      const costo = p ? Number(p.costo_unitario || 0) : 0;
      const importe = Number(m.cantidad || 0) * costo;
      const esTraspaso = (m.motivo_destino || "").startsWith("Traspaso");

      if (m.tipo_movimiento === "SALIDA" && !esTraspaso) {
        gastoConsumo30d += importe;
        const areaBase = (m.motivo_destino || "General")
          .replace(/^\[[^\]]+\]\s*/, "")
          .split(" - ")[0]
          .trim();
        consumoPorArea[areaBase] = (consumoPorArea[areaBase] || 0) + importe;

        if (!rankingProductos[m.codigo_barras]) {
          rankingProductos[m.codigo_barras] = {
            nombre: p ? p.nombre : m.codigo_barras,
            unidad: p ? p.unidad_medida : "",
            cantidad: 0,
            importe: 0,
          };
        }
        rankingProductos[m.codigo_barras].cantidad += Number(m.cantidad || 0);
        rankingProductos[m.codigo_barras].importe += importe;
      } else if (m.tipo_movimiento === "MERMA") {
        perdidaMerma30d += importe;
      }
    }

    const topAreas = Object.entries(consumoPorArea)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5);
    const maxAreaVal = topAreas.length
      ? Math.max(...topAreas.map((a) => a[1]), 1)
      : 1;
    const topProds = Object.values(rankingProductos)
      .sort((a, b) => b.cantidad - a.cantidad)
      .slice(0, 5);

    const tarjetasRanchos = ranchKeys
      .map((rKey) => {
        const lotesRancho = lotes.filter((l) => l.id_rancho === rKey);
        const valFarm = lotesRancho
          .filter((l) => (l.area || "FARMACIA") === "FARMACIA")
          .reduce((acc, l) => {
            const p = mapaProd.get(l.codigo_barras);
            return (
              acc +
              Number(l.existencia_actual) *
                Number(p ? p.costo_unitario || 0 : 0)
            );
          }, 0);
        const valAlm = lotesRancho
          .filter((l) => l.area === "ALMACEN")
          .reduce((acc, l) => {
            const p = mapaProd.get(l.codigo_barras);
            return (
              acc +
              Number(l.existencia_actual) *
                Number(p ? p.costo_unitario || 0 : 0)
            );
          }, 0);

        const bajos = productos.filter((p) => {
          const min = Number(p.stock_minimo || 0);
          const max = Number(p.stock_maximo || 0);
          if (min === 0 && max === 0) return false;
          const tot = lotesRancho
            .filter((l) => l.codigo_barras === p.codigo_barras)
            .reduce((acc, l) => acc + Number(l.existencia_actual), 0);
          return tot <= min;
        }).length;

        const proxCad = lotesRancho.filter((l) => {
          if (!l.fecha_caducidad) return false;
          const dias = Math.ceil(
            (new Date(l.fecha_caducidad) - hoy) / (1000 * 60 * 60 * 24),
          );
          return dias <= 30;
        }).length;

        const esActivo = state.activeRanchId === rKey;

        return `
                <div class="bg-white p-4 rounded-2xl border ${esActivo ? "border-emerald-500 ring-2 ring-emerald-500/20" : "border-slate-200"} shadow-sm flex flex-col justify-between gap-3">
                    <div>
                        <div class="flex items-center justify-between">
                            <span class="font-bold text-slate-900">${RANCH_NAMES[rKey]}</span>
                            ${esActivo ? '<span class="text-[10px] bg-emerald-100 text-emerald-800 px-2 py-0.5 rounded-full font-bold">ACTIVO</span>' : ""}
                        </div>
                        <div class="mt-2 text-xs text-slate-500 space-y-1">
                            <div>💊 Farmacia: <b class="text-emerald-700">${formatoMoneda(valFarm)}</b></div>
                            <div>📦 Almacén: <b class="text-amber-700">${formatoMoneda(valAlm)}</b></div>
                            <div>🚨 Bajo stock: <b class="${bajos > 0 ? "text-red-600" : "text-emerald-600"}">${bajos}</b></div>
                            <div>⏳ Caducidad ≤30d: <b class="${proxCad > 0 ? "text-amber-600" : "text-slate-700"}">${proxCad}</b></div>
                        </div>
                    </div>
                    <button data-switch-ranch="${rKey}" class="btn-switch-ranch w-full text-xs ${esActivo ? "bg-slate-100 text-slate-500 cursor-default" : "bg-slate-900 hover:bg-emerald-600 text-white"} font-semibold py-2 rounded-xl transition">
                        ${esActivo ? "Rancho en sesión" : "Operar en este rancho"}
                    </button>
                </div>`;
      })
      .join("");

    const filasMatriz = productos
      .map((p) => {
        let sumaGlobal = 0;
        const min = Number(p.stock_minimo || 0);
        const max = Number(p.stock_maximo || 0);
        const esSobrePedido = min === 0 && max === 0;

        const celdasRanchos = ranchKeys
          .map((rKey) => {
            const cant = lotes
              .filter(
                (l) =>
                  l.id_rancho === rKey && l.codigo_barras === p.codigo_barras,
              )
              .reduce((acc, l) => acc + Number(l.existencia_actual), 0);
            sumaGlobal += cant;
            const alerta = !esSobrePedido && cant <= min;
            return `<td class="py-3 px-3 text-center font-semibold ${alerta ? "text-red-600 bg-red-50/40" : "text-slate-700"}">${cant}</td>`;
          })
          .join("");

        const valorTotalProd = sumaGlobal * Number(p.costo_unitario || 0);

        return `
                <tr class="border-b border-slate-100 hover:bg-slate-50 text-xs">
                    <td class="py-3 px-4">
                        <div class="font-bold text-slate-900">
                            <span class="text-[10px] px-1.5 py-0.5 rounded mr-1 ${p.area === "ALMACEN" ? "bg-amber-100 text-amber-800" : "bg-emerald-100 text-emerald-800"}">${p.area || "FARMACIA"}</span>
                            ${p.nombre}
                        </div>
                        <div class="text-[11px] text-slate-400 font-mono">${p.codigo_barras} • ${p.unidad_medida} • Costo: ${formatoMoneda(p.costo_unitario)}</div>
                    </td>
                    ${celdasRanchos}
                    <td class="py-3 px-4 text-center font-extrabold text-emerald-700 bg-emerald-50/30">${sumaGlobal}</td>
                    <td class="py-3 px-4 text-right font-semibold text-slate-700">${formatoMoneda(valorTotalProd)}</td>
                </tr>`;
      })
      .join("");

    container.innerHTML = `
        <div class="space-y-6">
            <div>
                <h2 class="font-bold text-xl text-slate-900">🏢 Tablero Global y Reportes de Consumo y Costos (Admin)</h2>
                <p class="text-xs text-slate-500">Valorización separada de Farmacia y Almacén, consumo de los últimos 30 días y comparativo multi-rancho.</p>
            </div>

            <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                <div class="bg-slate-900 text-white p-5 rounded-2xl shadow-sm">
                    <span class="text-xs text-slate-400 uppercase font-semibold">Inventario Total Global</span>
                    <div class="text-2xl font-extrabold text-white mt-1">${formatoMoneda(valorInventarioGlobal)}</div>
                </div>
                <div class="bg-white p-5 rounded-2xl shadow-sm border border-emerald-200">
                    <span class="text-xs text-emerald-700 uppercase font-semibold">💊 Valor Farmacia (4 Ranchos)</span>
                    <div class="text-2xl font-extrabold text-emerald-600 mt-1">${formatoMoneda(valorFarmaciaGlobal)}</div>
                </div>
                <div class="bg-white p-5 rounded-2xl shadow-sm border border-amber-200">
                    <span class="text-xs text-amber-700 uppercase font-semibold">📦 Valor Almacén (4 Ranchos)</span>
                    <div class="text-2xl font-extrabold text-amber-600 mt-1">${formatoMoneda(valorAlmacenGlobal)}</div>
                </div>
                <div class="bg-white p-5 rounded-2xl shadow-sm border border-slate-200">
                    <span class="text-xs text-slate-500 uppercase font-semibold">Consumo / Mermas (30 días)</span>
                    <div class="text-lg font-extrabold text-slate-900 mt-1">${formatoMoneda(gastoConsumo30d)}</div>
                    <div class="text-xs font-semibold text-red-600">Merma: ${formatoMoneda(perdidaMerma30d)}</div>
                </div>
            </div>

            <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                ${tarjetasRanchos}
            </div>

            <div class="grid grid-cols-1 lg:grid-cols-2 gap-4">
                <div class="bg-white p-5 rounded-2xl shadow-sm border border-slate-200 space-y-3">
                    <h3 class="font-bold text-sm text-slate-800">📊 Gasto por Área Destino (Últimos 30 días)</h3>
                    ${
                      topAreas.length
                        ? topAreas
                            .map(([area, monto]) => {
                              const pct = Math.max(
                                5,
                                Math.round((monto / maxAreaVal) * 100),
                              );
                              return `
                                      <div class="space-y-1">
                                          <div class="flex justify-between text-xs">
                                              <span class="font-medium text-slate-700">${area}</span>
                                              <span class="font-bold text-slate-900">${formatoMoneda(monto)}</span>
                                          </div>
                                          <div class="w-full bg-slate-100 rounded-full h-2">
                                              <div class="bg-emerald-600 h-2 rounded-full" style="width: ${pct}%"></div>
                                          </div>
                                      </div>`;
                            })
                            .join("")
                        : `<p class="text-xs text-slate-400">Sin consumos valorizados en los últimos 30 días.</p>`
                    }
                </div>

                <div class="bg-white p-5 rounded-2xl shadow-sm border border-slate-200 space-y-3">
                    <h3 class="font-bold text-sm text-slate-800">🏆 Top 5 Productos Más Consumidos (30 días)</h3>
                    ${
                      topProds.length
                        ? topProds
                            .map(
                              (item, idx) => `
                                      <div class="flex items-center justify-between text-xs border-b border-slate-100 pb-2 last:border-0">
                                          <div>
                                              <span class="font-bold text-emerald-700 mr-1">#${idx + 1}</span>
                                              <span class="font-semibold text-slate-800">${item.nombre}</span>
                                          </div>
                                          <div class="text-right">
                                              <span class="font-bold text-slate-900">${item.cantidad} ${item.unidad}</span>
                                              <span class="text-slate-400 block text-[11px]">${formatoMoneda(item.importe)}</span>
                                          </div>
                                      </div>`,
                            )
                            .join("")
                        : `<p class="text-xs text-slate-400">Aún no hay salidas registradas en los últimos 30 días.</p>`
                    }
                </div>
            </div>

            <div class="bg-white rounded-2xl shadow-sm border border-slate-200 overflow-hidden">
                <div class="p-4 border-b border-slate-100 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <h3 class="font-bold text-slate-800 text-sm">Matriz Consolidada por Producto</h3>
                    <input id="filtro-global-prod" type="text" placeholder="Filtrar producto..." 
                        class="rounded-xl border border-slate-300 px-3 py-1.5 text-xs focus:border-emerald-600 focus:outline-none" />
                </div>
                <div class="overflow-x-auto">
                    <table class="w-full text-left">
                        <thead class="bg-slate-50 text-[11px] uppercase text-slate-500">
                            <tr>
                                <th class="py-3 px-4">Producto</th>
                                ${ranchKeys.map((k) => `<th class="py-3 px-3 text-center">${RANCH_NAMES[k]}</th>`).join("")}
                                <th class="py-3 px-4 text-center text-emerald-800">Total Global</th>
                                <th class="py-3 px-4 text-right">Valor Total</th>
                            </tr>
                        </thead>
                        <tbody id="tbody-global-matriz">
                            ${filasMatriz || '<tr><td colspan="7" class="p-6 text-center text-slate-400 text-sm">Sin productos registrados aún.</td></tr>'}
                        </tbody>
                    </table>
                </div>
            </div>
        </div>
        `;

    container.querySelectorAll(".btn-switch-ranch").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const nuevoRancho = btn.dataset.switchRanch;
        if (nuevoRancho === state.activeRanchId) return;

        state.activeRanchId = nuevoRancho;
        state.currentUser.id_rancho = nuevoRancho;
        localStorage.setItem(
          "vetalmacen_user_session_v1",
          JSON.stringify(state.currentUser),
        );

        actualizarBadgesCabecera();
        mostrarToast(
          `Cambiado a ${RANCH_NAMES[nuevoRancho] || nuevoRancho}`,
          "success",
        );
        await actualizarContadorAlertas();
        renderVistaGlobalAdmin(container);
      });
    });

    document
      .getElementById("filtro-global-prod")
      .addEventListener("input", (e) => {
        const q = e.target.value.toLowerCase().trim();
        document.querySelectorAll("#tbody-global-matriz tr").forEach((tr) => {
          tr.style.display = tr.textContent.toLowerCase().includes(q)
            ? ""
            : "none";
        });
      });
  } catch (err) {
    container.innerHTML = `<div class="bg-red-50 text-red-600 p-4 rounded-xl text-sm">Error al cargar tablero global: ${err.message}</div>`;
  }
}

// ============================================================================
// VISTA: PROTOCOLOS APLICADOS (SALIDAS REGISTRADAS DE PROTOCOLOS)
// ============================================================================
async function renderVistaProtocolosAplicados(container) {
  const ranchoNombre = RANCH_NAMES[state.activeRanchId] || state.activeRanchId;
  const area = obtenerAreaProtocoloActiva();

  container.innerHTML = `
    <div class="space-y-4">
      <div class="bg-white p-5 rounded-2xl shadow-sm border border-slate-200 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div>
          <h2 class="font-bold text-lg text-slate-800">📋 Protocolos Aplicados (Salidas) — ${ranchoNombre}</h2>
          <p class="text-xs text-slate-500">Historial agrupado por vale de los protocolos a los que se les ha dado salida, con corral, vaca y médico.</p>
        </div>

        <div class="flex flex-wrap gap-2">
          <select id="filtro-salida-prot-corral" class="rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-bold text-slate-800">
            <option value="TODOS">Todos los corrales</option>
            <option value="HOSPITAL">🏥 HOSPITAL</option>
            <option value="PARIDAS">🐄 PARIDAS</option>
            <option value="FRESCAS">🥛 FRESCAS</option>
            <option value="CRIANZA">🐮 CRIANZA</option>
          </select>

          <input
            type="text"
            id="filtro-salida-prot-txt"
            placeholder="Buscar vaca, médico, protocolo, folio o producto..."
            class="w-full sm:w-64 rounded-xl border border-slate-300 px-3 py-2 text-xs focus:border-indigo-600 focus:outline-none"
          />
        </div>
      </div>

      <div id="contenedor-salidas-protocolos" class="space-y-3">
        <div class="bg-white p-8 rounded-2xl text-center text-sm text-slate-500">Cargando salidas de protocolos...</div>
      </div>
    </div>
  `;

  try {
    const movs = await obtenerHistorialKardex(state.activeRanchId, 300, area);

    const movsProtocolos = (movs || []).filter((m) => {
      if (m.tipo_movimiento !== "SALIDA" && m.tipo_movimiento !== "MERMA") {
        return false;
      }
      const dest = String(m.motivo_destino || "");
      if (dest.includes("Vacunación:")) return false;
      if (dest.includes("Protocolos:")) return true;

      const sinFolio = dest.replace(/^\[[^\]]+\]\s*/, "").toUpperCase();
      return (
        dest.startsWith("[VALE-") &&
        CORRALES_PROTOCOLOS.some((c) => sinFolio.startsWith(c))
      );
    });

    const gruposMap = new Map();

    for (const m of movsProtocolos) {
      const rawMotivo = String(m.motivo_destino || "");
      const matchFolio = rawMotivo.match(/^\[(VALE-[^\]]+)\]\s*(.*)$/);
      const folio = matchFolio ? matchFolio[1] : `MOV-${m.id_movimiento}`;
      const resto = matchFolio ? matchFolio[2] : rawMotivo;

      const [corralPart, detallePart = ""] = resto.split(" - ");
      const corral = (corralPart || "GENERAL").trim().toUpperCase();

      let vacas = "";
      let medico = "";
      let protocolosTxt = "";

      for (const seg of detallePart.split("|").map((s) => s.trim())) {
        if (!seg) continue;
        if (seg.startsWith("Vacas:")) {
          vacas = seg.replace("Vacas:", "").trim();
        } else if (seg.startsWith("Médico:")) {
          medico = seg.replace("Médico:", "").trim();
        } else if (seg.startsWith("Protocolos:")) {
          protocolosTxt = seg.replace("Protocolos:", "").trim();
        } else if (!medico) {
          medico = seg;
        }
      }

      if (!gruposMap.has(folio)) {
        gruposMap.set(folio, {
          folio,
          fecha: m.fecha_movimiento,
          corral,
          vacas,
          medico,
          protocolos: protocolosTxt || "Salida de Protocolo",
          usuario: m.id_usuario,
          insumos: [],
        });
      }

      const prod = m.productos_almacen || {};
      const lote = m.inventario_lotes || {};
      gruposMap.get(folio).insumos.push({
        nombre: prod.nombre || m.codigo_barras,
        codigo: m.codigo_barras,
        cantidad: m.cantidad,
        unidad: prod.unidad_medida || "",
        lote: lote.numero_lote || "N/A",
      });
    }

    const listaVales = Array.from(gruposMap.values());
    const contenedor = document.getElementById("contenedor-salidas-protocolos");

    const badgeCorral = (c) => {
      if (c === "HOSPITAL")
        return `<span class="bg-red-100 text-red-800 px-2.5 py-0.5 rounded-full text-xs font-bold">🏥 HOSPITAL</span>`;
      if (c === "PARIDAS")
        return `<span class="bg-emerald-100 text-emerald-800 px-2.5 py-0.5 rounded-full text-xs font-bold">🐄 PARIDAS</span>`;
      if (c === "FRESCAS")
        return `<span class="bg-sky-100 text-sky-800 px-2.5 py-0.5 rounded-full text-xs font-bold">🥛 FRESCAS</span>`;
      if (c === "CRIANZA")
        return `<span class="bg-amber-100 text-amber-900 px-2.5 py-0.5 rounded-full text-xs font-bold">🐮 CRIANZA</span>`;
      return `<span class="bg-slate-100 text-slate-700 px-2.5 py-0.5 rounded-full text-xs font-bold">${c}</span>`;
    };

    const renderTarjetasSalidas = (items) => {
      if (!items.length) {
        contenedor.innerHTML = `
          <div class="bg-white p-8 rounded-2xl border border-dashed border-slate-300 text-center text-sm text-slate-400">
            No hay salidas de protocolos registradas con esos filtros.
          </div>`;
        return;
      }

      contenedor.innerHTML = items
        .map((g) => {
          const fechaFmt = new Date(g.fecha).toLocaleString("es-MX", {
            day: "2-digit",
            month: "2-digit",
            year: "numeric",
            hour: "2-digit",
            minute: "2-digit",
          });

          const filasInsumos = g.insumos
            .map(
              (ins) => `
              <div class="flex items-center justify-between py-1.5 border-b border-slate-100 last:border-0 text-xs">
                <div>
                  <span class="font-semibold text-slate-800">${ins.nombre}</span>
                  <span class="text-[11px] text-slate-400 font-mono ml-1">(Lote: ${ins.lote})</span>
                </div>
                <span class="font-mono font-bold text-slate-900">${ins.cantidad} ${ins.unidad}</span>
              </div>`,
            )
            .join("");

          return `
            <div class="bg-white rounded-2xl border border-slate-200 p-4 shadow-sm space-y-3">
              <div class="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-2.5">
                <div class="flex flex-wrap items-center gap-2">
                  <span class="px-2.5 py-0.5 rounded bg-indigo-600 text-white font-mono text-xs font-bold">
                    💉 ${g.protocolos}
                  </span>
                  ${badgeCorral(g.corral)}
                  ${
                    g.vacas
                      ? `<span class="px-2.5 py-0.5 rounded-full bg-slate-900 text-white text-xs font-bold">🐄 Vaca(s): ${g.vacas}</span>`
                      : ""
                  }
                  ${
                    g.medico
                      ? `<span class="px-2.5 py-0.5 rounded-full bg-amber-100 text-amber-950 text-xs font-bold">🩺 ${g.medico}</span>`
                      : ""
                  }
                </div>
                <div class="text-right text-xs text-slate-500">
                  <span class="font-mono font-semibold text-slate-700">${g.folio}</span> • ${fechaFmt}
                </div>
              </div>

              <div class="bg-slate-50 rounded-xl px-3.5 py-1.5 border border-slate-100">
                ${filasInsumos}
              </div>
            </div>`;
        })
        .join("");
    };

    renderTarjetasSalidas(listaVales);

    const filtrarSalidas = () => {
      const corralSel = document.getElementById(
        "filtro-salida-prot-corral",
      ).value;
      const q = document
        .getElementById("filtro-salida-prot-txt")
        .value.trim()
        .toLowerCase();

      const filtrados = listaVales.filter((g) => {
        const matchCorral = corralSel === "TODOS" || g.corral === corralSel;
        const matchTxt =
          !q ||
          g.folio.toLowerCase().includes(q) ||
          g.protocolos.toLowerCase().includes(q) ||
          g.vacas.toLowerCase().includes(q) ||
          g.medico.toLowerCase().includes(q) ||
          g.corral.toLowerCase().includes(q) ||
          g.insumos.some((i) => i.nombre.toLowerCase().includes(q));
        return matchCorral && matchTxt;
      });

      renderTarjetasSalidas(filtrados);
    };

    document
      .getElementById("filtro-salida-prot-corral")
      ?.addEventListener("change", filtrarSalidas);
    document
      .getElementById("filtro-salida-prot-txt")
      ?.addEventListener("input", filtrarSalidas);
  } catch (err) {
    document.getElementById("contenedor-salidas-protocolos").innerHTML =
      `<div class="bg-red-50 text-red-600 p-4 rounded-xl text-sm">Error al cargar salidas de protocolos: ${err.message}</div>`;
  }
}

// ============================================================================
// VISTA: VACUNAS APLICADAS (SALIDAS REGISTRADAS DE KITS DE VACUNACIÓN)
// ============================================================================
async function renderVistaVacunasAplicadas(container) {
  const ranchoNombre = RANCH_NAMES[state.activeRanchId] || state.activeRanchId;
  const area = obtenerAreaProtocoloActiva();

  container.innerHTML = `
    <div class="space-y-4">
      <div class="bg-white p-5 rounded-2xl shadow-sm border border-slate-200 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div>
          <h2 class="font-bold text-lg text-slate-800">🐄 Vacunas Aplicadas (Jornadas) — ${ranchoNombre}</h2>
          <p class="text-xs text-slate-500">Historial agrupado por vale de los kits de vacunación/secado, vacas vacunadas, médico y consumibles entregados.</p>
        </div>

        <div class="flex flex-wrap gap-2">
          <select id="filtro-salida-vac-corral" class="rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-bold text-slate-800">
            <option value="TODOS">Todos los corrales</option>
            <option value="SECADO">🥛 SECADO</option>
            <option value="CRIANZA">🐮 CRIANZA</option>
            <option value="PARIDAS">🐄 PARIDAS</option>
            <option value="FRESCAS">🥛 FRESCAS</option>
            <option value="HOSPITAL">🏥 HOSPITAL</option>
          </select>

          <input
            type="text"
            id="filtro-salida-vac-txt"
            placeholder="Buscar médico, kit, vacas, folio o vacuna..."
            class="w-full sm:w-64 rounded-xl border border-slate-300 px-3 py-2 text-xs focus:border-teal-600 focus:outline-none"
          />
        </div>
      </div>

      <div id="contenedor-salidas-vacunas" class="space-y-3">
        <div class="bg-white p-8 rounded-2xl text-center text-sm text-slate-500">Cargando jornadas de vacunación...</div>
      </div>
    </div>
  `;

  try {
    const movs = await obtenerHistorialKardex(state.activeRanchId, 300, area);

    const movsVacunas = (movs || []).filter((m) => {
      if (m.tipo_movimiento !== "SALIDA" && m.tipo_movimiento !== "MERMA") {
        return false;
      }
      const dest = String(m.motivo_destino || "");
      return dest.includes("Vacunación:");
    });

    const gruposMap = new Map();

    for (const m of movsVacunas) {
      const rawMotivo = String(m.motivo_destino || "");
      const matchFolio = rawMotivo.match(/^\[(VALE-[^\]]+)\]\s*(.*)$/);
      const folio = matchFolio ? matchFolio[1] : `MOV-${m.id_movimiento}`;
      const resto = matchFolio ? matchFolio[2] : rawMotivo;

      const [corralPart, detallePart = ""] = resto.split(" - ");
      const corral = (corralPart || "SECADO").trim().toUpperCase();

      let vacas = "";
      let medico = "";
      let kitTxt = "";

      for (const seg of detallePart.split("|").map((s) => s.trim())) {
        if (!seg) continue;
        if (seg.startsWith("Vacas:")) {
          vacas = seg.replace("Vacas:", "").trim();
        } else if (seg.startsWith("Médico:")) {
          medico = seg.replace("Médico:", "").trim();
        } else if (seg.startsWith("Vacunación:")) {
          kitTxt = seg.replace("Vacunación:", "").trim();
        }
      }

      if (!gruposMap.has(folio)) {
        gruposMap.set(folio, {
          folio,
          fecha: m.fecha_movimiento,
          corral,
          vacas,
          medico,
          kit: kitTxt || "Jornada de Vacunación",
          usuario: m.id_usuario,
          insumos: [],
        });
      }

      const prod = m.productos_almacen || {};
      const lote = m.inventario_lotes || {};
      gruposMap.get(folio).insumos.push({
        nombre: prod.nombre || m.codigo_barras,
        codigo: m.codigo_barras,
        cantidad: m.cantidad,
        unidad: prod.unidad_medida || "",
        lote: lote.numero_lote || "N/A",
      });
    }

    const listaVales = Array.from(gruposMap.values());
    const contenedor = document.getElementById("contenedor-salidas-vacunas");

    const renderTarjetasVacunas = (items) => {
      if (!items.length) {
        contenedor.innerHTML = `
          <div class="bg-white p-8 rounded-2xl border border-dashed border-slate-300 text-center text-sm text-slate-400">
            No hay jornadas de vacunación registradas aún con esos filtros.
          </div>`;
        return;
      }

      contenedor.innerHTML = items
        .map((g) => {
          const fechaFmt = new Date(g.fecha).toLocaleString("es-MX", {
            day: "2-digit",
            month: "2-digit",
            year: "numeric",
            hour: "2-digit",
            minute: "2-digit",
          });

          const filasInsumos = g.insumos
            .map(
              (ins) => `
              <div class="flex items-center justify-between py-1.5 border-b border-slate-100 last:border-0 text-xs">
                <div>
                  <span class="font-semibold text-slate-800">${ins.nombre}</span>
                  <span class="text-[11px] text-slate-400 font-mono ml-1">(Lote: ${ins.lote})</span>
                </div>
                <span class="font-mono font-bold text-slate-900">${ins.cantidad} ${ins.unidad}</span>
              </div>`,
            )
            .join("");

          return `
            <div class="bg-white rounded-2xl border border-teal-200 p-4 shadow-sm space-y-3">
              <div class="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-2.5">
                <div class="flex flex-wrap items-center gap-2">
                  <span class="px-2.5 py-0.5 rounded bg-teal-700 text-white font-mono text-xs font-bold">
                    🐄 ${g.kit}
                  </span>
                  <span class="bg-teal-50 text-teal-900 border border-teal-200 px-2.5 py-0.5 rounded-full text-xs font-bold">
                    📍 ${g.corral}
                  </span>
                  ${
                    g.vacas
                      ? `<span class="px-2.5 py-0.5 rounded-full bg-slate-900 text-white text-xs font-bold">🐄 ${g.vacas}</span>`
                      : ""
                  }
                  ${
                    g.medico
                      ? `<span class="px-2.5 py-0.5 rounded-full bg-amber-100 text-amber-950 text-xs font-bold">🩺 ${g.medico}</span>`
                      : ""
                  }
                </div>
                <div class="text-right text-xs text-slate-500">
                  <span class="font-mono font-semibold text-slate-700">${g.folio}</span> • ${fechaFmt}
                </div>
              </div>

              <div class="bg-slate-50 rounded-xl px-3.5 py-1.5 border border-slate-100">
                ${filasInsumos}
              </div>
            </div>`;
        })
        .join("");
    };

    renderTarjetasVacunas(listaVales);

    const filtrarSalidas = () => {
      const corralSel = document.getElementById(
        "filtro-salida-vac-corral",
      ).value;
      const q = document
        .getElementById("filtro-salida-vac-txt")
        .value.trim()
        .toLowerCase();

      const filtrados = listaVales.filter((g) => {
        const matchCorral = corralSel === "TODOS" || g.corral === corralSel;
        const matchTxt =
          !q ||
          g.folio.toLowerCase().includes(q) ||
          g.kit.toLowerCase().includes(q) ||
          g.vacas.toLowerCase().includes(q) ||
          g.medico.toLowerCase().includes(q) ||
          g.corral.toLowerCase().includes(q) ||
          g.insumos.some((i) => i.nombre.toLowerCase().includes(q));
        return matchCorral && matchTxt;
      });

      renderTarjetasVacunas(filtrados);
    };

    document
      .getElementById("filtro-salida-vac-corral")
      ?.addEventListener("change", filtrarSalidas);
    document
      .getElementById("filtro-salida-vac-txt")
      ?.addEventListener("input", filtrarSalidas);
  } catch (err) {
    document.getElementById("contenedor-salidas-vacunas").innerHTML =
      `<div class="bg-red-50 text-red-600 p-4 rounded-xl text-sm">Error al cargar jornadas de vacunación: ${err.message}</div>`;
  }
}

// ============================================================================
// MÓDULO DE PROTOCOLOS DE FARMACIA (KITS / JERINGAS PREPARADAS + ETIQUETA 80MM)
// ============================================================================
function obtenerAreaProtocoloActiva() {
  return state.activeAreaFilter && state.activeAreaFilter !== "TODAS"
    ? state.activeAreaFilter
    : "FARMACIA";
}

function sincronizarDestinoProtocoloEnVale(nuevoDestino) {
  destinoProtocoloSeleccionado = CORRALES_PROTOCOLOS.includes(nuevoDestino)
    ? nuevoDestino
    : "HOSPITAL";
  const selectVale = document.getElementById("vale-destino-area");
  if (selectVale && protocolosCargadosEnVale.length > 0) {
    selectVale.value = destinoProtocoloSeleccionado;
  }
  actualizarBarraResumenModalProtocolos();
}

function sincronizarVacasProtocoloEnVale(valor) {
  vacasProtocoloSeleccionadas = String(valor || "");
  const inpVale = document.getElementById("vale-vacas");
  if (inpVale) {
    inpVale.value = vacasProtocoloSeleccionadas;
  }
  actualizarBarraResumenModalProtocolos();
}

function actualizarBarraResumenModalProtocolos() {
  const barra = document.getElementById("barra-resumen-vale-modal");
  const texto = document.getElementById("texto-resumen-vale-modal");
  if (!barra || !texto) return;

  if (!valeSalidaItems.length) {
    barra.classList.add("hidden");
    return;
  }

  barra.classList.remove("hidden");
  const resumenProts = protocolosCargadosEnVale.length
    ? ` (${protocolosCargadosEnVale.join(" + ")})`
    : "";
  const resumenVacas = vacasProtocoloSeleccionadas.trim()
    ? ` • Vacas: ${vacasProtocoloSeleccionadas.trim()}`
    : "";
  texto.textContent = `🛒 Corral: ${destinoProtocoloSeleccionado}${resumenVacas} • ${valeSalidaItems.length} producto(s)${resumenProts}`;
}

async function abrirModalProtocolos() {
  const modal = document.getElementById("modal-protocolos");
  if (!modal) return;
  modal.classList.remove("hidden");

  const selectCorral = document.getElementById("protocolo-destino-corral");
  if (selectCorral) {
    selectCorral.value = destinoProtocoloSeleccionado;
  }

  const inpVacasModal = document.getElementById("protocolo-vacas-input");
  if (inpVacasModal) {
    inpVacasModal.value = vacasProtocoloSeleccionadas;
  }

  cambiarTabProtocolo("usar");
  actualizarBarraResumenModalProtocolos();
  await poblarDatalistProductosProtocolo();
  await cargarProtocolosFarmacia();
}

function cerrarModalProtocolos() {
  const modal = document.getElementById("modal-protocolos");
  if (modal) modal.classList.add("hidden");
}

function cambiarTabProtocolo(tab) {
  const esUsar = tab === "usar";
  document
    .getElementById("vista-protocolos-lista")
    ?.classList.toggle("hidden", !esUsar);
  document
    .getElementById("vista-protocolos-form")
    ?.classList.toggle("hidden", esUsar);

  const btnUsar = document.getElementById("tab-btn-usar-protocolo");
  const btnNuevo = document.getElementById("tab-btn-nuevo-protocolo");

  if (btnUsar && btnNuevo) {
    btnUsar.className = esUsar
      ? "px-4 py-2 text-sm font-bold rounded-t-lg border-b-2 border-indigo-600 text-indigo-700 bg-white cursor-pointer"
      : "px-4 py-2 text-sm font-semibold rounded-t-lg border-b-2 border-transparent text-slate-600 hover:text-slate-900 cursor-pointer";
    btnNuevo.className = !esUsar
      ? "px-4 py-2 text-sm font-bold rounded-t-lg border-b-2 border-indigo-600 text-indigo-700 bg-white cursor-pointer"
      : "px-4 py-2 text-sm font-semibold rounded-t-lg border-b-2 border-transparent text-slate-600 hover:text-slate-900 cursor-pointer";
  }
}

async function poblarDatalistProductosProtocolo() {
  const dl = document.getElementById("datalist-productos-protocolo");
  const dlVac = document.getElementById("datalist-productos-vacunas");
  try {
    const lotes = await obtenerExistenciasRancho(
      state.activeRanchId,
      obtenerAreaProtocoloActiva(),
    );
    CATALOGO_PROTOCOLO_MAP.clear();

    for (const l of lotes || []) {
      const prod = l.productos_almacen || {};
      if (l.codigo_barras && !CATALOGO_PROTOCOLO_MAP.has(l.codigo_barras)) {
        CATALOGO_PROTOCOLO_MAP.set(l.codigo_barras, {
          nombre: prod.nombre || l.codigo_barras,
          unidad: prod.unidad_medida || "",
          stock: 0,
        });
      }
      if (l.codigo_barras && CATALOGO_PROTOCOLO_MAP.has(l.codigo_barras)) {
        const reg = CATALOGO_PROTOCOLO_MAP.get(l.codigo_barras);
        reg.stock += Number(l.existencia_actual || 0);
      }
    }

    const optionsHtml = Array.from(CATALOGO_PROTOCOLO_MAP.entries())
      .map(
        ([cod, info]) =>
          `<option value="${cod}">${info.nombre} (${info.unidad})</option>`,
      )
      .join("");

    if (dl) dl.innerHTML = optionsHtml;
    if (dlVac) dlVac.innerHTML = optionsHtml;
  } catch (err) {
    console.warn("No se pudo cargar catálogo para protocolos/vacunas:", err);
  }
}

function obtenerNombreProductoProtocolo(codigo) {
  const info = CATALOGO_PROTOCOLO_MAP.get(codigo);
  return info ? info.nombre : codigo;
}

async function cargarProtocolosFarmacia() {
  const db = getSupabaseClientProtocolos();
  if (!db) {
    mostrarToast("No se encontró conexión activa a Supabase.", "error");
    return [];
  }

  const rancho = state.activeRanchId;
  const area = obtenerAreaProtocoloActiva();

  const { data, error } = await db
    .from("protocolos_farmacia")
    .select(`
      id_protocolo,
      codigo_protocolo,
      nombre_protocolo,
      descripcion,
      activo,
      protocolos_farmacia_detalle (
        id_detalle,
        codigo_barras,
        cantidad_por_dosis
      )
    `)
    .eq("id_rancho", rancho)
    .eq("area", area)
    .eq("activo", true)
    .order("nombre_protocolo", { ascending: true });

  if (error) {
    console.error("Error cargando protocolos:", error);
    mostrarToast("Error al cargar protocolos: " + error.message, "error");
    return [];
  }

  LISTA_PROTOCOLOS_CACHE = data || [];
  renderizarListaProtocolos(LISTA_PROTOCOLOS_CACHE);
  return LISTA_PROTOCOLOS_CACHE;
}

function renderizarListaProtocolos(lista) {
  const contenedor = document.getElementById("contenedor-lista-protocolos");
  if (!contenedor) return;

  if (!lista || lista.length === 0) {
    contenedor.innerHTML = `
      <div class="col-span-full text-center py-8 text-slate-500 text-sm border border-dashed border-slate-300 rounded-xl">
        No hay protocolos registrados aún. Crea el primero en la pestaña <b>+ Crear / Editar Protocolo</b>.
      </div>`;
    return;
  }

  contenedor.innerHTML = lista
    .map((p) => {
      const codigo = (
        p.codigo_protocolo || `PROT-${String(p.id_protocolo).padStart(3, "0")}`
      ).toUpperCase();
      const detalles = p.protocolos_farmacia_detalle || [];
      const insumosHtml = detalles
        .map((d) => {
          const info = CATALOGO_PROTOCOLO_MAP.get(d.codigo_barras);
          const nombre = info ? info.nombre : d.codigo_barras;
          const unidad = info?.unidad ? ` ${info.unidad}` : "";
          return `<li class="flex justify-between text-xs text-slate-600">
            <span class="truncate pr-2">${nombre}</span>
            <span class="font-mono font-bold text-slate-800">${d.cantidad_por_dosis}${unidad}</span>
          </li>`;
        })
        .join("");

      return `
      <div class="border border-slate-200 rounded-xl p-3.5 bg-white shadow-xs flex flex-col justify-between gap-3">
        <div>
          <div class="flex items-start justify-between gap-2">
            <div>
              <span class="inline-block px-2 py-0.5 rounded bg-indigo-50 text-indigo-700 font-mono text-xs font-bold">
                ${codigo}
              </span>
              <h4 class="font-bold text-slate-900 text-sm mt-1">${p.nombre_protocolo}</h4>
            </div>
            <div class="flex items-center gap-1">
              <button type="button" onclick="imprimirEtiquetaProtocoloById(${p.id_protocolo})" title="Imprimir código de barras"
                class="px-2 py-1 rounded-lg text-xs font-semibold text-slate-700 hover:text-indigo-700 hover:bg-indigo-50 border border-slate-200 cursor-pointer">
                🖨️ Etiqueta
              </button>
              <button type="button" onclick="editarProtocoloById(${p.id_protocolo})" title="Editar protocolo"
                class="px-2 py-1 rounded-lg text-xs font-semibold text-slate-700 hover:text-amber-700 hover:bg-amber-50 border border-slate-200 cursor-pointer">
                ✏️
              </button>
            </div>
          </div>
          ${p.descripcion ? `<p class="text-xs text-slate-500 mt-1">${p.descripcion}</p>` : ""}
          <ul class="mt-2.5 pt-2 border-t border-slate-100 space-y-1">
            ${insumosHtml || '<li class="text-xs text-slate-400">Sin insumos asignados</li>'}
          </ul>
        </div>

        <div class="flex items-center gap-2 pt-2 border-t border-slate-100">
          <input type="number" id="dosis-prot-${p.id_protocolo}" min="1" step="1" value="1"
            class="w-20 px-2.5 py-1.5 border border-slate-300 rounded-lg text-sm font-bold text-center" />
          <button type="button" onclick="cargarProtocoloDesdeModal(${p.id_protocolo})"
            class="flex-1 py-1.5 px-3 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold transition cursor-pointer">
            + Sumar al Vale
          </button>
        </div>
      </div>`;
    })
    .join("");
}

function filtrarListaProtocolos() {
  const q = (document.getElementById("filtro-protocolos")?.value || "")
    .trim()
    .toLowerCase();
  if (!q) {
    renderizarListaProtocolos(LISTA_PROTOCOLOS_CACHE);
    return;
  }
  const filtrados = LISTA_PROTOCOLOS_CACHE.filter(
    (p) =>
      (p.nombre_protocolo || "").toLowerCase().includes(q) ||
      (p.codigo_protocolo || "").toLowerCase().includes(q),
  );
  renderizarListaProtocolos(filtrados);
}

async function cargarProtocoloDesdeModal(idProtocolo) {
  const prot = LISTA_PROTOCOLOS_CACHE.find(
    (p) => p.id_protocolo === idProtocolo,
  );
  const inputDosis = document.getElementById(`dosis-prot-${idProtocolo}`);
  const dosis = parseFloat(inputDosis?.value || "1");
  if (!prot) return;

  const selectCorral = document.getElementById("protocolo-destino-corral");
  if (selectCorral) {
    destinoProtocoloSeleccionado = selectCorral.value;
  }

  const inpVacasModal = document.getElementById("protocolo-vacas-input");
  if (inpVacasModal) {
    vacasProtocoloSeleccionadas = inpVacasModal.value;
  }

  if (state.activeView !== "escaner") {
    await cambiarVista("escaner");
  }

  await agregarProtocoloAlVale(prot, dosis);
  if (inputDosis) inputDosis.value = "1";
  actualizarBarraResumenModalProtocolos();
}

async function buscarYAgregarProtocoloPorCodigo(codigoEscaneado, dosis = 1) {
  const codigoLimpio = normalizarCodigoProtocolo(codigoEscaneado);
  if (!codigoLimpio) return false;

  const db = getSupabaseClientProtocolos();
  if (!db) return false;

  const { data: protocolo, error } = await db
    .from("protocolos_farmacia")
    .select(`
      id_protocolo,
      codigo_protocolo,
      nombre_protocolo,
      descripcion,
      protocolos_farmacia_detalle (
        id_detalle,
        codigo_barras,
        cantidad_por_dosis
      )
    `)
    .eq("id_rancho", state.activeRanchId)
    .eq("area", obtenerAreaProtocoloActiva())
    .eq("activo", true)
    .ilike("codigo_protocolo", codigoLimpio)
    .maybeSingle();

  if (error || !protocolo) return false;

  await agregarProtocoloAlVale(protocolo, dosis);
  return true;
}

async function agregarProtocoloAlVale(protocolo, numeroDosis = 1) {
  const dosis = parseFloat(numeroDosis);
  if (!protocolo || isNaN(dosis) || dosis <= 0) {
    mostrarToast("Ingresa una cantidad válida de dosis/jeringas.", "warning");
    return;
  }

  const detalles = protocolo.protocolos_farmacia_detalle || [];
  if (detalles.length === 0) {
    mostrarToast("Este protocolo no tiene insumos configurados.", "warning");
    return;
  }

  let lotesAgregados = 0;

  for (const item of detalles) {
    const cantidadRequerida = Number(
      (parseFloat(item.cantidad_por_dosis) * dosis).toFixed(3),
    );

    const producto = await buscarProductoPorCodigo(
      item.codigo_barras,
      state.activeRanchId,
      obtenerAreaProtocoloActiva(),
    );

    if (!producto || !producto.lotes || producto.lotes.length === 0) {
      mostrarToast(
        `Sin stock disponible para ${item.codigo_barras} (${protocolo.nombre_protocolo}).`,
        "error",
      );
      continue;
    }

    let restante = cantidadRequerida;

    for (const lote of producto.lotes) {
      if (restante <= 0) break;
      const disponible = parseFloat(lote.existencia_actual || 0);
      if (disponible <= 0) continue;

      const tomar = Math.min(disponible, restante);
      const ok = agregarItemAlCarritoInterno(producto, lote, tomar);
      if (ok) {
        restante = Number((restante - tomar).toFixed(3));
        lotesAgregados++;
      } else {
        break;
      }
    }

    if (restante > 0) {
      mostrarToast(
        `Stock incompleto de ${producto.nombre}: faltaron ${restante} ${producto.unidad_medida}.`,
        "warning",
      );
    }
  }

  if (lotesAgregados > 0) {
    const claveCorta = (
      protocolo.codigo_protocolo || protocolo.nombre_protocolo
    ).replace(/^PROT-/i, "");
    protocolosCargadosEnVale.push(`${claveCorta} x${dosis}`);
    renderCarritoValeSalida();

    mostrarToast(
      `💉 Protocolo "${protocolo.nombre_protocolo}" (x${dosis}) agregado → ${destinoProtocoloSeleccionado}.`,
      "success",
    );
  }
}

function generarCodigoProtocoloAuto() {
  const consecutivo = String((LISTA_PROTOCOLOS_CACHE?.length || 0) + 1).padStart(
    3,
    "0",
  );
  const input = document.getElementById("prot-codigo");
  if (input) input.value = `PROT-${consecutivo}`;
}

function resetFormProtocolo() {
  document.getElementById("prot-edit-id").value = "";
  document.getElementById("prot-codigo").value = "";
  document.getElementById("prot-nombre").value = "";
  document.getElementById("prot-descripcion").value = "";
  document.getElementById("prot-insumo-codigo").value = "";
  document.getElementById("prot-insumo-cantidad").value = "1";
  INSUMOS_PROTOCOLO_TEMP = [];
  renderizarTablaInsumosTemp();
}

function editarProtocoloById(idProtocolo) {
  const prot = LISTA_PROTOCOLOS_CACHE.find(
    (p) => p.id_protocolo === idProtocolo,
  );
  if (!prot) return;

  document.getElementById("prot-edit-id").value = prot.id_protocolo;
  document.getElementById("prot-codigo").value = prot.codigo_protocolo || "";
  document.getElementById("prot-nombre").value = prot.nombre_protocolo || "";
  document.getElementById("prot-descripcion").value = prot.descripcion || "";

  INSUMOS_PROTOCOLO_TEMP = (prot.protocolos_farmacia_detalle || []).map((d) => ({
    codigo_barras: d.codigo_barras,
    nombre: obtenerNombreProductoProtocolo(d.codigo_barras),
    cantidad_por_dosis: parseFloat(d.cantidad_por_dosis),
  }));

  renderizarTablaInsumosTemp();
  cambiarTabProtocolo("nuevo");
}

function agregarInsumoTemporalProtocolo() {
  const inputCod = document.getElementById("prot-insumo-codigo");
  const inputCant = document.getElementById("prot-insumo-cantidad");

  const codigo = (inputCod?.value || "").trim();
  const cantidad = parseFloat(inputCant?.value || "0");

  if (!codigo) {
    mostrarToast("Escanea o escribe el código de barras del insumo.", "warning");
    return;
  }
  if (isNaN(cantidad) || cantidad <= 0) {
    mostrarToast("Ingresa una cantidad válida mayor a 0.", "warning");
    return;
  }

  const existente = INSUMOS_PROTOCOLO_TEMP.find(
    (i) => i.codigo_barras === codigo,
  );
  if (existente) {
    existente.cantidad_por_dosis = Number(
      (existente.cantidad_por_dosis + cantidad).toFixed(3),
    );
  } else {
    INSUMOS_PROTOCOLO_TEMP.push({
      codigo_barras: codigo,
      nombre: obtenerNombreProductoProtocolo(codigo),
      cantidad_por_dosis: cantidad,
    });
  }

  inputCod.value = "";
  inputCant.value = "1";
  inputCod.focus();
  renderizarTablaInsumosTemp();
}

function quitarInsumoTemporalProtocolo(index) {
  INSUMOS_PROTOCOLO_TEMP.splice(index, 1);
  renderizarTablaInsumosTemp();
}

function renderizarTablaInsumosTemp() {
  const tbody = document.getElementById("tbody-insumos-protocolo");
  if (!tbody) return;

  if (INSUMOS_PROTOCOLO_TEMP.length === 0) {
    tbody.innerHTML = `<tr><td colspan="4" class="px-3 py-4 text-center text-slate-400">Agrega al menos un insumo al protocolo</td></tr>`;
    return;
  }

  tbody.innerHTML = INSUMOS_PROTOCOLO_TEMP.map(
    (item, idx) => `
    <tr>
      <td class="px-3 py-2 font-mono font-semibold">${item.codigo_barras}</td>
      <td class="px-3 py-2">${item.nombre}</td>
      <td class="px-3 py-2 text-right font-bold">${item.cantidad_por_dosis}</td>
      <td class="px-3 py-2 text-center">
        <button type="button" onclick="quitarInsumoTemporalProtocolo(${idx})" class="text-rose-600 hover:text-rose-800 font-bold cursor-pointer">
          ✕
        </button>
      </td>
    </tr>
  `,
  ).join("");
}

async function guardarProtocoloFarmacia() {
  const db = getSupabaseClientProtocolos();
  if (!db) {
    mostrarToast("No se encontró conexión a Supabase.", "error");
    return;
  }

  const idEdit = document.getElementById("prot-edit-id").value;
  let codigo = (document.getElementById("prot-codigo").value || "")
    .trim()
    .toUpperCase();
  const nombre = (document.getElementById("prot-nombre").value || "").trim();
  const descripcion = (
    document.getElementById("prot-descripcion").value || ""
  ).trim();

  if (!nombre) {
    mostrarToast("Escribe el nombre del protocolo.", "warning");
    return;
  }
  if (!codigo) {
    codigo = `PROT-${String((LISTA_PROTOCOLOS_CACHE?.length || 0) + 1).padStart(3, "0")}`;
  }
  if (!codigo.startsWith("PROT-")) {
    codigo = `PROT-${codigo}`;
  }
  if (INSUMOS_PROTOCOLO_TEMP.length === 0) {
    mostrarToast("Agrega al menos un insumo al protocolo.", "warning");
    return;
  }

  const rancho = state.activeRanchId;
  const area = obtenerAreaProtocoloActiva();
  let idProtocolo = idEdit ? parseInt(idEdit, 10) : null;

  if (idProtocolo) {
    const { error } = await db
      .from("protocolos_farmacia")
      .update({
        codigo_protocolo: codigo,
        nombre_protocolo: nombre,
        descripcion: descripcion || null,
      })
      .eq("id_protocolo", idProtocolo);

    if (error) {
      mostrarToast("Error al actualizar protocolo: " + error.message, "error");
      return;
    }

    await db
      .from("protocolos_farmacia_detalle")
      .delete()
      .eq("id_protocolo", idProtocolo);
  } else {
    const { data, error } = await db
      .from("protocolos_farmacia")
      .insert({
        id_rancho: rancho,
        area: area,
        codigo_protocolo: codigo,
        nombre_protocolo: nombre,
        descripcion: descripcion || null,
        activo: true,
      })
      .select("id_protocolo")
      .single();

    if (error) {
      mostrarToast("Error al guardar protocolo: " + error.message, "error");
      return;
    }
    idProtocolo = data.id_protocolo;
  }

  const filasDetalle = INSUMOS_PROTOCOLO_TEMP.map((i) => ({
    id_protocolo: idProtocolo,
    codigo_barras: i.codigo_barras,
    cantidad_por_dosis: i.cantidad_por_dosis,
  }));

  const { error: errDet } = await db
    .from("protocolos_farmacia_detalle")
    .insert(filasDetalle);
  if (errDet) {
    mostrarToast("Error guardando insumos: " + errDet.message, "error");
    return;
  }

  mostrarToast(`Protocolo "${nombre}" (${codigo}) guardado.`, "success");
  resetFormProtocolo();
  await cargarProtocolosFarmacia();
  cambiarTabProtocolo("usar");
}

function imprimirEtiquetaProtocoloById(idProtocolo) {
  const prot = LISTA_PROTOCOLOS_CACHE.find(
    (p) => p.id_protocolo === idProtocolo,
  );
  if (!prot) return;
  const codigo = (
    prot.codigo_protocolo || `PROT-${String(prot.id_protocolo).padStart(3, "0")}`
  ).toUpperCase();
  const totalInsumos = (prot.protocolos_farmacia_detalle || []).length;
  const resumen =
    totalInsumos > 0
      ? `${totalInsumos} insumo${totalInsumos === 1 ? "" : "s"} • Protocolo Veterinario`
      : "Protocolo Veterinario";

  imprimirEtiquetaCodigo(codigo, `PROT: ${prot.nombre_protocolo}`, resumen);
}

// ============================================================================
// MÓDULO DE KITS DE VACUNACIÓN Y SECADO (BIOLÓGICOS FIJOS + AGUJAS/JERINGAS)
// ============================================================================
function sincronizarDestinoVacunaEnVale(nuevoDestino) {
  destinoVacunaSeleccionado = CORRALES_VACUNAS.includes(nuevoDestino)
    ? nuevoDestino
    : "SECADO";
  const selectVale = document.getElementById("vale-destino-area");
  if (selectVale && vacunasCargadasEnVale.length > 0) {
    selectVale.value = destinoVacunaSeleccionado;
  }
  actualizarBarraResumenVacunasModal();
}

function sincronizarMedicoVacunaEnVale(valor) {
  ultimoMedicoCapturado = String(valor || "").toUpperCase();
  const inpVale = document.getElementById("vale-medico");
  if (inpVale) {
    inpVale.value = ultimoMedicoCapturado;
  }
}

function actualizarCalculoVacunasEnVivo(val) {
  const num = parseInt(val, 10);
  cantidadVacasJornada = !isNaN(num) && num > 0 ? num : 1;
  renderizarListaVacunas(LISTA_VACUNAS_CACHE);
}

function actualizarBarraResumenVacunasModal() {
  const barra = document.getElementById("barra-resumen-vacunas-modal");
  const texto = document.getElementById("texto-resumen-vacunas-modal");
  if (!barra || !texto) return;

  if (!valeSalidaItems.length) {
    barra.classList.add("hidden");
    return;
  }

  barra.classList.remove("hidden");
  const resumenVacs = vacunasCargadasEnVale.length
    ? ` (${vacunasCargadasEnVale.join(" + ")})`
    : "";
  texto.textContent = `🛒 Corral: ${destinoVacunaSeleccionado} • ${valeSalidaItems.length} producto(s) en vale${resumenVacs}`;
}

async function abrirModalVacunas(codigoPreseleccionado = null) {
  const modal = document.getElementById("modal-vacunas");
  if (!modal) return;
  modal.classList.remove("hidden");

  const selectCorral = document.getElementById("vacuna-destino-corral");
  if (selectCorral) {
    selectCorral.value = destinoVacunaSeleccionado;
  }

  const inpVacas = document.getElementById("vacuna-cantidad-vacas");
  if (inpVacas) {
    inpVacas.value = cantidadVacasJornada;
  }

  const inpMed = document.getElementById("vacuna-medico-input");
  if (inpMed) {
    inpMed.value = ultimoMedicoCapturado;
  }

  cambiarTabVacuna("usar");
  actualizarBarraResumenVacunasModal();
  await poblarDatalistProductosProtocolo();
  poblarSelectorConsumiblesVacuna();
  renderizarConsumiblesVacunaSeleccionados();
  await cargarKitsVacunas(codigoPreseleccionado);
}

function cerrarModalVacunas() {
  const modal = document.getElementById("modal-vacunas");
  if (modal) modal.classList.add("hidden");
}

function cambiarTabVacuna(tab) {
  const esUsar = tab === "usar";
  document
    .getElementById("vista-vacunas-lista")
    ?.classList.toggle("hidden", !esUsar);
  document
    .getElementById("vista-vacunas-form")
    ?.classList.toggle("hidden", esUsar);

  const btnUsar = document.getElementById("tab-btn-usar-vacuna");
  const btnNuevo = document.getElementById("tab-btn-nuevo-vacuna");

  if (btnUsar && btnNuevo) {
    btnUsar.className = esUsar
      ? "px-4 py-2 text-sm font-bold rounded-t-lg border-b-2 border-teal-600 text-teal-800 bg-white cursor-pointer"
      : "px-4 py-2 text-sm font-semibold rounded-t-lg border-b-2 border-transparent text-slate-600 hover:text-slate-900 cursor-pointer";
    btnNuevo.className = !esUsar
      ? "px-4 py-2 text-sm font-bold rounded-t-lg border-b-2 border-teal-600 text-teal-800 bg-white cursor-pointer"
      : "px-4 py-2 text-sm font-semibold rounded-t-lg border-b-2 border-transparent text-slate-600 hover:text-slate-900 cursor-pointer";
  }
}

function poblarSelectorConsumiblesVacuna() {
  const select = document.getElementById("vacuna-consumible-select");
  if (!select) return;

  const consumibles = Array.from(CATALOGO_PROTOCOLO_MAP.entries())
    .filter(([_, info]) => {
      const n = String(info.nombre || "").toUpperCase();
      return (
        n.includes("JERINGA") ||
        n.includes("AGUJA") ||
        n.includes("GUANTE") ||
        n.includes("TORUNDA") ||
        n.includes("ALGODON")
      );
    })
    .sort((a, b) => a[1].nombre.localeCompare(b[1].nombre));

  select.innerHTML = [
    `<option value="">Selecciona aguja, jeringa o consumible...</option>`,
    ...consumibles.map(
      ([cod, info]) =>
        `<option value="${cod}">${info.nombre} (Disp: ${info.stock} ${info.unidad})</option>`,
    ),
  ].join("");
}

function agregarConsumibleVacuna() {
  const select = document.getElementById("vacuna-consumible-select");
  const inpCant = document.getElementById("vacuna-consumible-cant");
  const codigo = normalizarCodigoInternoEscaneado((select?.value || "").trim());
  const cantidad = parseFloat(inpCant?.value || "0");

  if (!codigo) {
    mostrarToast("Selecciona una aguja o jeringa del listado.", "warning");
    return;
  }
  if (isNaN(cantidad) || cantidad <= 0) {
    mostrarToast("Ingresa una cantidad válida mayor a 0.", "warning");
    return;
  }

  const info = CATALOGO_PROTOCOLO_MAP.get(codigo) || {
    nombre: codigo,
    unidad: "Pieza",
  };
  const existente = CONSUMIBLES_VACUNA_SELECCIONADOS.find(
    (c) => c.codigo_barras === codigo,
  );
  if (existente) {
    existente.cantidad = Number((existente.cantidad + cantidad).toFixed(3));
  } else {
    CONSUMIBLES_VACUNA_SELECCIONADOS.push({
      codigo_barras: codigo,
      nombre: info.nombre,
      unidad: info.unidad,
      cantidad,
    });
  }

  select.value = "";
  inpCant.value = "1";
  renderizarConsumiblesVacunaSeleccionados();
}

function quitarConsumibleVacuna(index) {
  CONSUMIBLES_VACUNA_SELECCIONADOS.splice(index, 1);
  renderizarConsumiblesVacunaSeleccionados();
}

function renderizarConsumiblesVacunaSeleccionados() {
  const box = document.getElementById(
    "lista-consumibles-vacuna-seleccionados",
  );
  if (!box) return;

  if (!CONSUMIBLES_VACUNA_SELECCIONADOS.length) {
    box.innerHTML = `<div class="text-xs text-amber-800/80 italic">Ningún consumible agregado aún (puedes agregar las agujas y jeringas que pidió el médico).</div>`;
    return;
  }

  box.innerHTML = CONSUMIBLES_VACUNA_SELECCIONADOS.map(
    (item, idx) => `
      <div class="flex items-center justify-between bg-white border border-amber-200 rounded-lg px-3 py-1.5 text-xs">
        <span class="font-semibold text-slate-800">${item.nombre}</span>
        <div class="flex items-center gap-2">
          <span class="font-mono font-bold text-amber-950">${item.cantidad} ${item.unidad}</span>
          <button type="button" onclick="quitarConsumibleVacuna(${idx})" class="text-red-600 hover:text-red-800 font-bold cursor-pointer">✕</button>
        </div>
      </div>
    `,
  ).join("");
}

async function cargarKitsVacunas(codigoResaltar = null) {
  const db = getSupabaseClientProtocolos();
  if (!db) {
    mostrarToast("No se encontró conexión activa a Supabase.", "error");
    return [];
  }

  const rancho = state.activeRanchId;
  const area = obtenerAreaProtocoloActiva();

  const { data, error } = await db
    .from("vacunas_kits")
    .select(`
      id_kit,
      codigo_kit,
      nombre_kit,
      descripcion,
      activo,
      vacunas_kits_detalle (
        id_detalle,
        codigo_barras,
        dosis_por_vaca
      )
    `)
    .eq("id_rancho", rancho)
    .eq("area", area)
    .eq("activo", true)
    .order("nombre_kit", { ascending: true });

  if (error) {
    console.error("Error cargando kits de vacunas:", error);
    mostrarToast("Error al cargar kits de vacunas: " + error.message, "error");
    return [];
  }

  LISTA_VACUNAS_CACHE = data || [];
  renderizarListaVacunas(LISTA_VACUNAS_CACHE, codigoResaltar);
  return LISTA_VACUNAS_CACHE;
}

function renderizarListaVacunas(lista, codigoResaltar = null) {
  const contenedor = document.getElementById("contenedor-lista-vacunas");
  if (!contenedor) return;

  if (!lista || lista.length === 0) {
    contenedor.innerHTML = `
      <div class="text-center py-6 text-slate-500 text-sm border border-dashed border-slate-300 rounded-xl">
        No hay kits de vacunación registrados aún. Crea el primero en <b>+ Crear / Editar Kit de Vacunas</b>.
      </div>`;
    return;
  }

  const nVacas = Math.max(1, Number(cantidadVacasJornada || 1));

  contenedor.innerHTML = lista
    .map((k) => {
      const codigo = (
        k.codigo_kit || `VAC-${String(k.id_kit).padStart(3, "0")}`
      ).toUpperCase();
      const resaltado =
        codigoResaltar && codigo === codigoResaltar.toUpperCase();
      const detalles = k.vacunas_kits_detalle || [];

      const filasCalculadas = detalles
        .map((d) => {
          const info = CATALOGO_PROTOCOLO_MAP.get(d.codigo_barras);
          const nombre = info ? info.nombre : d.codigo_barras;
          const unidad = info?.unidad || "Pieza";
          const disp = info?.stock ?? 0;
          const porVaca = Number(d.dosis_por_vaca || 1);
          const totalReq = Number((porVaca * nVacas).toFixed(3));
          const alcanza = disp >= totalReq;

          return `
            <div class="flex items-center justify-between text-xs py-1.5 border-b border-slate-100 last:border-0">
              <div class="min-w-0 pr-2">
                <span class="font-semibold text-slate-800">${nombre}</span>
                <span class="text-[11px] text-slate-400 ml-1">(${porVaca} × ${nVacas} vacas)</span>
              </div>
              <div class="text-right whitespace-nowrap">
                <span class="font-mono font-extrabold ${alcanza ? "text-teal-800" : "text-red-600"}">
                  ${totalReq} ${unidad}
                </span>
                <span class="text-[10px] ${alcanza ? "text-slate-400" : "text-red-600 font-bold"} block">
                  Disp: ${disp}
                </span>
              </div>
            </div>`;
        })
        .join("");

      return `
      <div class="border ${resaltado ? "border-teal-500 ring-2 ring-teal-500/20" : "border-slate-200"} rounded-xl p-4 bg-white shadow-xs space-y-3">
        <div class="flex flex-wrap items-start justify-between gap-2">
          <div>
            <span class="inline-block px-2 py-0.5 rounded bg-teal-50 text-teal-800 font-mono text-xs font-bold">
              ${codigo}
            </span>
            <h4 class="font-bold text-slate-900 text-base mt-1">${k.nombre_kit}</h4>
            ${k.descripcion ? `<p class="text-xs text-slate-500 mt-0.5">${k.descripcion}</p>` : ""}
          </div>
          <div class="flex items-center gap-1.5">
            <button type="button" onclick="imprimirEtiquetaVacunaById(${k.id_kit})"
              class="px-2.5 py-1 rounded-lg text-xs font-semibold text-slate-700 hover:text-teal-800 hover:bg-teal-50 border border-slate-200 cursor-pointer">
              🖨️ Etiqueta
            </button>
            <button type="button" onclick="editarKitVacunaById(${k.id_kit})"
              class="px-2.5 py-1 rounded-lg text-xs font-semibold text-slate-700 hover:text-amber-700 hover:bg-amber-50 border border-slate-200 cursor-pointer">
              ✏️ Editar
            </button>
          </div>
        </div>

        <div class="bg-slate-50 rounded-xl px-3.5 py-2 border border-slate-200">
          <div class="text-[11px] font-bold uppercase text-slate-500 mb-1">
            Cálculo Automático para ${nVacas} Vaca(s):
          </div>
          ${filasCalculadas || '<div class="text-xs text-slate-400">Sin biológicos asignados</div>'}
        </div>

        <button type="button" onclick="cargarKitVacunasAlVale(${k.id_kit})"
          class="w-full py-2.5 px-4 rounded-xl bg-teal-600 hover:bg-teal-700 text-white text-sm font-bold transition cursor-pointer shadow-xs">
          + Sumar Kit (${nVacas} vacas) + Consumibles al Vale
        </button>
      </div>`;
    })
    .join("");
}

async function cargarKitVacunasAlVale(idKit) {
  const kit = LISTA_VACUNAS_CACHE.find((k) => k.id_kit === idKit);
  if (!kit) return;

  const inpVacas = document.getElementById("vacuna-cantidad-vacas");
  const nVacas = parseInt(inpVacas?.value || "1", 10);
  if (isNaN(nVacas) || nVacas <= 0) {
    mostrarToast("Ingresa una cantidad válida de vacas.", "warning");
    return;
  }
  cantidadVacasJornada = nVacas;

  const selectCorral = document.getElementById("vacuna-destino-corral");
  if (selectCorral) {
    destinoVacunaSeleccionado = selectCorral.value;
  }

  const inpMed = document.getElementById("vacuna-medico-input");
  if (inpMed && inpMed.value.trim()) {
    ultimoMedicoCapturado = inpMed.value.trim().toUpperCase();
  }

  const detalles = kit.vacunas_kits_detalle || [];
  if (!detalles.length && !CONSUMIBLES_VACUNA_SELECCIONADOS.length) {
    mostrarToast(
      "Este kit no tiene vacunas ni consumibles configurados.",
      "warning",
    );
    return;
  }

  if (state.activeView !== "escaner") {
    await cambiarVista("escaner");
  }

  const itemsAProcesar = [
    ...detalles.map((d) => ({
      codigo_barras: normalizarCodigoInternoEscaneado(d.codigo_barras),
      nombreSugerido: obtenerNombreProductoProtocolo(d.codigo_barras),
      cantidad: Number((Number(d.dosis_por_vaca || 1) * nVacas).toFixed(3)),
      esConsumible: false,
    })),
    ...CONSUMIBLES_VACUNA_SELECCIONADOS.map((c) => ({
      codigo_barras: normalizarCodigoInternoEscaneado(c.codigo_barras),
      nombreSugerido: c.nombre || c.codigo_barras,
      cantidad: Number(c.cantidad),
      esConsumible: true,
    })),
  ];

  let agregados = 0;

  for (const item of itemsAProcesar) {
    let producto = await buscarProductoPorCodigo(
      item.codigo_barras,
      state.activeRanchId,
      obtenerAreaProtocoloActiva(),
    );

    if (!producto) {
      producto = await buscarProductoPorCodigo(
        item.codigo_barras,
        state.activeRanchId,
        "TODAS",
      );
    }

    if (!producto || !producto.lotes || producto.lotes.length === 0) {
      mostrarToast(
        `Sin stock disponible en ${RANCH_NAMES[state.activeRanchId] || state.activeRanchId} para "${item.nombreSugerido}" (${item.codigo_barras}).`,
        "error",
      );
      continue;
    }

    let restante = item.cantidad;
    for (const lote of producto.lotes) {
      if (restante <= 0) break;
      const disponible = parseFloat(lote.existencia_actual || 0);
      if (disponible <= 0) continue;

      const tomar = Math.min(disponible, restante);
      const ok = agregarItemAlCarritoInterno(producto, lote, tomar);
      if (ok) {
        restante = Number((restante - tomar).toFixed(3));
        agregados++;
      } else {
        break;
      }
    }

    if (restante > 0) {
      mostrarToast(
        `Stock incompleto de ${producto.nombre}: faltaron ${restante} ${producto.unidad_medida}.`,
        "warning",
      );
    }
  }

  if (agregados > 0) {
    const claveCorta = (kit.codigo_kit || kit.nombre_kit).replace(
      /^VAC-/i,
      "",
    );
    vacunasCargadasEnVale.push(`${claveCorta} (${nVacas} vacas)`);
    vacasProtocoloSeleccionadas = `${nVacas} vacas`;
    CONSUMIBLES_VACUNA_SELECCIONADOS = [];
    renderizarConsumiblesVacunaSeleccionados();
    renderCarritoValeSalida();
    actualizarBarraResumenVacunasModal();

    mostrarToast(
      `🐄 Kit "${kit.nombre_kit}" para ${nVacas} vacas agregado → ${destinoVacunaSeleccionado}.`,
      "success",
    );
  }
}

function generarCodigoVacunaAuto() {
  const consecutivo = String((LISTA_VACUNAS_CACHE?.length || 0) + 1).padStart(
    3,
    "0",
  );
  const input = document.getElementById("vac-codigo");
  if (input) input.value = `VAC-${consecutivo}`;
}

function resetFormVacuna() {
  document.getElementById("vac-edit-id").value = "";
  document.getElementById("vac-codigo").value = "";
  document.getElementById("vac-nombre").value = "";
  document.getElementById("vac-descripcion").value = "";
  document.getElementById("vac-insumo-codigo").value = "";
  document.getElementById("vac-insumo-cantidad").value = "1";
  INSUMOS_VACUNA_TEMP = [];
  renderizarTablaInsumosVacunaTemp();
}

function editarKitVacunaById(idKit) {
  const kit = LISTA_VACUNAS_CACHE.find((k) => k.id_kit === idKit);
  if (!kit) return;

  document.getElementById("vac-edit-id").value = kit.id_kit;
  document.getElementById("vac-codigo").value = kit.codigo_kit || "";
  document.getElementById("vac-nombre").value = kit.nombre_kit || "";
  document.getElementById("vac-descripcion").value = kit.descripcion || "";

  INSUMOS_VACUNA_TEMP = (kit.vacunas_kits_detalle || []).map((d) => ({
    codigo_barras: d.codigo_barras,
    nombre: obtenerNombreProductoProtocolo(d.codigo_barras),
    dosis_por_vaca: parseFloat(d.dosis_por_vaca),
  }));

  renderizarTablaInsumosVacunaTemp();
  cambiarTabVacuna("nuevo");
}

function agregarInsumoTemporalVacuna() {
  const inputCod = document.getElementById("vac-insumo-codigo");
  const inputCant = document.getElementById("vac-insumo-cantidad");

  const codigo = normalizarCodigoInternoEscaneado(
    (inputCod?.value || "").trim(),
  );
  const dosis = parseFloat(inputCant?.value || "0");

  if (!codigo) {
    mostrarToast("Escanea o escribe el código de barras de la vacuna.", "warning");
    return;
  }
  if (isNaN(dosis) || dosis <= 0) {
    mostrarToast("Ingresa una dosis válida mayor a 0.", "warning");
    return;
  }

  const existente = INSUMOS_VACUNA_TEMP.find((i) => i.codigo_barras === codigo);
  if (existente) {
    existente.dosis_por_vaca = Number(
      (existente.dosis_por_vaca + dosis).toFixed(3),
    );
  } else {
    INSUMOS_VACUNA_TEMP.push({
      codigo_barras: codigo,
      nombre: obtenerNombreProductoProtocolo(codigo),
      dosis_por_vaca: dosis,
    });
  }

  inputCod.value = "";
  inputCant.value = "1";
  inputCod.focus();
  renderizarTablaInsumosVacunaTemp();
}

function quitarInsumoTemporalVacuna(index) {
  INSUMOS_VACUNA_TEMP.splice(index, 1);
  renderizarTablaInsumosVacunaTemp();
}

function renderizarTablaInsumosVacunaTemp() {
  const tbody = document.getElementById("tbody-insumos-vacunas");
  if (!tbody) return;

  if (INSUMOS_VACUNA_TEMP.length === 0) {
    tbody.innerHTML = `<tr><td colspan="4" class="px-3 py-4 text-center text-slate-400">Agrega al menos un biológico o secador al kit</td></tr>`;
    return;
  }

  tbody.innerHTML = INSUMOS_VACUNA_TEMP.map(
    (item, idx) => `
    <tr>
      <td class="px-3 py-2 font-mono font-semibold">${item.codigo_barras}</td>
      <td class="px-3 py-2">${item.nombre}</td>
      <td class="px-3 py-2 text-right font-bold">${item.dosis_por_vaca}</td>
      <td class="px-3 py-2 text-center">
        <button type="button" onclick="quitarInsumoTemporalVacuna(${idx})" class="text-rose-600 hover:text-rose-800 font-bold cursor-pointer">
          ✕
        </button>
      </td>
    </tr>
  `,
  ).join("");
}

async function guardarKitVacunas() {
  const db = getSupabaseClientProtocolos();
  if (!db) {
    mostrarToast("No se encontró conexión a Supabase.", "error");
    return;
  }

  const idEdit = document.getElementById("vac-edit-id").value;
  let codigo = (document.getElementById("vac-codigo").value || "")
    .trim()
    .toUpperCase();
  const nombre = (document.getElementById("vac-nombre").value || "").trim();
  const descripcion = (
    document.getElementById("vac-descripcion").value || ""
  ).trim();

  if (!nombre) {
    mostrarToast("Escribe el nombre del kit de vacunación.", "warning");
    return;
  }
  if (!codigo) {
    codigo = `VAC-${String((LISTA_VACUNAS_CACHE?.length || 0) + 1).padStart(3, "0")}`;
  }
  if (!codigo.startsWith("VAC-")) {
    codigo = `VAC-${codigo}`;
  }
  if (INSUMOS_VACUNA_TEMP.length === 0) {
    mostrarToast("Agrega al menos un biológico al kit.", "warning");
    return;
  }

  const rancho = state.activeRanchId;
  const area = obtenerAreaProtocoloActiva();
  let idKit = idEdit ? parseInt(idEdit, 10) : null;

  if (idKit) {
    const { error } = await db
      .from("vacunas_kits")
      .update({
        codigo_kit: codigo,
        nombre_kit: nombre,
        descripcion: descripcion || null,
      })
      .eq("id_kit", idKit);

    if (error) {
      mostrarToast("Error al actualizar kit: " + error.message, "error");
      return;
    }

    await db.from("vacunas_kits_detalle").delete().eq("id_kit", idKit);
  } else {
    const { data, error } = await db
      .from("vacunas_kits")
      .insert({
        id_rancho: rancho,
        area: area,
        codigo_kit: codigo,
        nombre_kit: nombre,
        descripcion: descripcion || null,
        activo: true,
      })
      .select("id_kit")
      .single();

    if (error) {
      mostrarToast("Error al guardar kit: " + error.message, "error");
      return;
    }
    idKit = data.id_kit;
  }

  const filasDetalle = INSUMOS_VACUNA_TEMP.map((i) => ({
    id_kit: idKit,
    codigo_barras: i.codigo_barras,
    dosis_por_vaca: i.dosis_por_vaca,
  }));

  const { error: errDet } = await db
    .from("vacunas_kits_detalle")
    .insert(filasDetalle);
  if (errDet) {
    mostrarToast("Error guardando biológicos: " + errDet.message, "error");
    return;
  }

  mostrarToast(`Kit de vacunación "${nombre}" (${codigo}) guardado.`, "success");
  resetFormVacuna();
  await cargarKitsVacunas();
  cambiarTabVacuna("usar");
}

function imprimirEtiquetaVacunaById(idKit) {
  const kit = LISTA_VACUNAS_CACHE.find((k) => k.id_kit === idKit);
  if (!kit) return;
  const codigo = (
    kit.codigo_kit || `VAC-${String(kit.id_kit).padStart(3, "0")}`
  ).toUpperCase();
  const totalInsumos = (kit.vacunas_kits_detalle || []).length;
  const resumen =
    totalInsumos > 0
      ? `${totalInsumos} biológico${totalInsumos === 1 ? "" : "s"} • Kit Vacunación`
      : "Kit de Vacunación";

  imprimirEtiquetaCodigo(codigo, `VAC: ${kit.nombre_kit}`, resumen);
}

// Exponer funciones al ámbito global (necesario por type="module")
Object.assign(window, {
  abrirModalProtocolos,
  cerrarModalProtocolos,
  cambiarTabProtocolo,
  filtrarListaProtocolos,
  generarCodigoProtocoloAuto,
  agregarInsumoTemporalProtocolo,
  quitarInsumoTemporalProtocolo,
  resetFormProtocolo,
  guardarProtocoloFarmacia,
  cargarProtocoloDesdeModal,
  sincronizarDestinoProtocoloEnVale,
  sincronizarVacasProtocoloEnVale,
  imprimirEtiquetaProtocoloById,
  editarProtocoloById,
  abrirModalVacunas,
  cerrarModalVacunas,
  cambiarTabVacuna,
  sincronizarDestinoVacunaEnVale,
  sincronizarMedicoVacunaEnVale,
  actualizarCalculoVacunasEnVivo,
  agregarConsumibleVacuna,
  quitarConsumibleVacuna,
  cargarKitVacunasAlVale,
  generarCodigoVacunaAuto,
  agregarInsumoTemporalVacuna,
  quitarInsumoTemporalVacuna,
  resetFormVacuna,
  guardarKitVacunas,
  imprimirEtiquetaVacunaById,
  editarKitVacunaById,
});
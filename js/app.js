// js/app.js
import { RANCH_NAMES, state } from "./config.js?v=14";
import {
  renderVistaCompras,
  renderVistaRequisiciones,
} from "./compras.js?v=10";
import {
  cargarRanchosActivos,
  iniciarSesionConPin,
  restaurarSesion,
  cerrarSesion,
  esRolSoloEntradas,
  esRolSoloSalidas,
} from "./auth.js?v=14";
import { DualScanner } from "./scanner.js?v=14";
import {
  cargarColaOffline,
  sincronizarColaOffline,
  obtenerAlertasRancho,
} from "./inventory.js?v=15";
import { mostrarToast } from "./ui.js?v=13";
import { appHooks } from "./helpers.js?v=1";
import {
  renderVistaEntradasLector,
  evaluarCodigoParaEntrada,
  renderVistaMisEntradas,
} from "./entradas.js?v=3";
import {
  renderVistaEscaner,
  procesarCodigoEscaneado,
  renderFormularioAltaOEntrada,
} from "./escaner-vale.js?v=1";
import {
  renderVistaProtocolosAplicados,
  renderVistaVacunasAplicadas,
  registrarFuncionesGlobalesProtocolosYVacunas,
} from "./protocolos-vacunas.js?v=1";
import {
  renderVistaExistencias,
  renderVistaKardex,
  renderVistaAlertas,
  renderVistaSincronizacion,
  renderVistaGlobalAdmin,
} from "./vistas-admin.js?v=7";
import { renderVistaSalidasLinyu } from "./salidas-linyu.js?v=1";

// Registrar funciones en window para los onclick de index.html
registrarFuncionesGlobalesProtocolosYVacunas();

// Conectar callbacks compartidos
appHooks.cambiarVista = cambiarVista;
appHooks.actualizarContadorAlertas = actualizarContadorAlertas;
appHooks.actualizarBadgesCabecera = actualizarBadgesCabecera;
appHooks.procesarCodigoEscaneado = procesarCodigoEscaneado;
appHooks.evaluarCodigoParaEntrada = evaluarCodigoParaEntrada;
appHooks.intentarSincronizarOffline = intentarSincronizarOffline;

function refrescarIconos() {
  if (window.lucide && typeof window.lucide.createIcons === "function") {
    window.lucide.createIcons();
  }
}

document.addEventListener("DOMContentLoaded", async () => {
  cargarColaOffline();
  configurarListenersRed();
  actualizarEstadoRedUI();
  refrescarIconos();
  await inicializarLogin();

  const sesion = restaurarSesion();
  if (sesion) {
    mostrarApp(sesion);
    await intentarSincronizarOffline();
  }
});

function actualizarEstadoRedUI() {
  const online = navigator.onLine;
  const pcBadge = document.getElementById("net-status-pc");
  const mobBadge = document.getElementById("net-status-mob");

  if (pcBadge) {
    pcBadge.className = online
      ? "inline-flex items-center gap-1.5 font-bold px-2.5 py-1 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200"
      : "inline-flex items-center gap-1.5 font-bold px-2.5 py-1 rounded-full bg-amber-50 text-amber-800 border border-amber-300";
    pcBadge.innerHTML = online
      ? `<span class="w-2 h-2 rounded-full bg-emerald-500"></span> En línea`
      : `<span class="w-2 h-2 rounded-full bg-amber-500 animate-pulse"></span> Modo Offline`;
  }

  if (mobBadge) {
    mobBadge.className = online
      ? "inline-flex items-center gap-1 text-[10px] font-bold px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300"
      : "inline-flex items-center gap-1 text-[10px] font-bold px-2 py-0.5 rounded-full bg-amber-500/25 text-amber-300";
    mobBadge.innerHTML = online
      ? `<span class="w-1.5 h-1.5 rounded-full bg-emerald-400"></span> Online`
      : `<span class="w-1.5 h-1.5 rounded-full bg-amber-400 animate-pulse"></span> Offline`;
  }
}

function configurarListenersRed() {
  window.addEventListener("online", async () => {
    state.isOnline = true;
    actualizarEstadoRedUI();
    await intentarSincronizarOffline();
  });

  window.addEventListener("offline", () => {
    state.isOnline = false;
    actualizarEstadoRedUI();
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
    const container = document.getElementById("view-container");
    if (state.activeView === "existencias") renderVistaExistencias(container);
    if (state.activeView === "sincronizacion")
      renderVistaSincronizacion(container);
    if (state.activeView === "mis-entradas") renderVistaMisEntradas(container);
  }
}

async function inicializarLogin() {
  const selectRancho = document.getElementById("select-rancho");
  const gridRanchos = document.getElementById("ranch-cards-grid");
  const inputPin = document.getElementById("input-pin");
  const dotsBox = document.getElementById("pin-dots-display");
  const formLogin = document.getElementById("login-form");
  const errorBox = document.getElementById("login-error");

  const ranchos = await cargarRanchosActivos();
  selectRancho.innerHTML = ranchos
    .map(
      (r) =>
        `<option value="${r.id_rancho}">${RANCH_NAMES[r.id_rancho] || r.nombre}</option>`,
    )
    .join("");

  const metaRanchos = {
    MATANUZKA: { sub: "Sede Principal", icon: "warehouse" },
    EDEN: { sub: "Corrales y Ordeña", icon: "tractor" },
    ESPERANZA: { sub: "Producción y Campo", icon: "sprout" },
    ARADOS: { sub: "Crianza y Almacén", icon: "barn" },
  };

  const seleccionarRanchoCard = (idRancho) => {
    selectRancho.value = idRancho;
    gridRanchos?.querySelectorAll(".ranch-card-btn").forEach((btn) => {
      const activo = btn.dataset.ranchoId === idRancho;
      btn.className = activo
        ? "ranch-card-btn relative text-left p-3 sm:p-3.5 rounded-2xl border-2 border-emerald-500 bg-emerald-50/70 shadow-sm transition cursor-pointer"
        : "ranch-card-btn relative text-left p-3 sm:p-3.5 rounded-2xl border-2 border-slate-200 bg-white hover:border-slate-300 hover:bg-slate-50 transition cursor-pointer";
      const chk = btn.querySelector(".ranch-check");
      if (chk) chk.classList.toggle("hidden", !activo);
    });
  };

  if (gridRanchos) {
    gridRanchos.innerHTML = ranchos
      .map((r) => {
        const nombre = RANCH_NAMES[r.id_rancho] || r.nombre;
        const meta = metaRanchos[r.id_rancho] || {
          sub: "Almacén Operativo",
          icon: "map-pin",
        };
        return `
          <button
            type="button"
            data-rancho-id="${r.id_rancho}"
            class="ranch-card-btn relative text-left p-3 sm:p-3.5 rounded-2xl border-2 border-slate-200 bg-white hover:border-slate-300 transition cursor-pointer"
          >
            <span class="ranch-check hidden absolute top-2.5 right-2.5 w-5 h-5 rounded-full bg-emerald-600 text-white flex items-center justify-center">
              <i data-lucide="check" class="w-3 h-3"></i>
            </span>
            <div class="w-8 h-8 rounded-xl bg-emerald-100/80 text-emerald-700 flex items-center justify-center mb-2">
              <i data-lucide="${meta.icon}" class="w-4 h-4"></i>
            </div>
            <div class="font-extrabold text-sm text-slate-900 leading-tight">${nombre}</div>
            <div class="text-[11px] text-slate-500 mt-0.5">${meta.sub}</div>
          </button>
        `;
      })
      .join("");

    gridRanchos.querySelectorAll(".ranch-card-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        seleccionarRanchoCard(btn.dataset.ranchoId);
      });
    });

    if (ranchos.length > 0) {
      seleccionarRanchoCard(selectRancho.value || ranchos[0].id_rancho);
    }
    refrescarIconos();
  }

  const actualizarPuntosPin = () => {
    const len = (inputPin.value || "").length;
    const totalDots = Math.max(4, len);
    if (!dotsBox) return;
    dotsBox.innerHTML = Array.from({ length: totalDots })
      .map((_, i) =>
        i < len
          ? `<span class="w-3.5 h-3.5 rounded-full bg-emerald-600 scale-110 shadow-xs transition-all"></span>`
          : `<span class="w-3.5 h-3.5 rounded-full bg-slate-300 transition-all"></span>`,
      )
      .join("");
  };

  const agregarDigitoPin = (digito) => {
    if ((inputPin.value || "").length >= 6) return;
    inputPin.value = `${inputPin.value || ""}${digito}`;
    errorBox.classList.add("hidden");
    actualizarPuntosPin();
  };

  const borrarUltimoDigitoPin = () => {
    inputPin.value = (inputPin.value || "").slice(0, -1);
    actualizarPuntosPin();
  };

  const limpiarPin = () => {
    inputPin.value = "";
    errorBox.classList.add("hidden");
    actualizarPuntosPin();
  };

  document.querySelectorAll(".pin-key-btn").forEach((btn) => {
    btn.addEventListener("click", () => agregarDigitoPin(btn.dataset.digit));
  });
  document
    .getElementById("btn-pin-backspace")
    ?.addEventListener("click", borrarUltimoDigitoPin);
  document
    .getElementById("btn-pin-clear")
    ?.addEventListener("click", limpiarPin);

  document.addEventListener("keydown", (e) => {
    const loginScreen = document.getElementById("login-screen");
    if (!loginScreen || loginScreen.classList.contains("hidden")) return;
    if (/^[0-9]$/.test(e.key)) {
      e.preventDefault();
      agregarDigitoPin(e.key);
    } else if (e.key === "Backspace") {
      e.preventDefault();
      borrarUltimoDigitoPin();
    } else if (e.key === "Escape") {
      e.preventDefault();
      limpiarPin();
    } else if (e.key === "Enter") {
      e.preventDefault();
      formLogin.requestSubmit();
    }
  });

  formLogin.addEventListener("submit", async (e) => {
    e.preventDefault();
    errorBox.classList.add("hidden");
    const idRancho = selectRancho.value;
    const pin = inputPin.value;

    if (!pin) {
      errorBox.textContent = "Ingresa tu PIN de acceso.";
      errorBox.classList.remove("hidden");
      return;
    }

    try {
      const sesion = await iniciarSesionConPin(idRancho, pin);
      limpiarPin();
      mostrarApp(sesion);
    } catch (err) {
      errorBox.textContent = err.message;
      errorBox.classList.remove("hidden");
      limpiarPin();
    }
  });
}

function actualizarBadgesCabecera() {
  const nombreRancho = RANCH_NAMES[state.activeRanchId] || state.activeRanchId;
  const etiquetasArea = {
    FARMACIA: "💊 Farmacia",
    ALMACEN: "📦 Almacén",
    MANTENIMIENTO: "🛠️ Mantenimiento",
    LIMPIEZA: "🧼 Limpieza",
    TODAS: "🌐 Todas las Áreas",
  };
  const etiquetaArea =
    etiquetasArea[state.activeAreaFilter] || state.activeAreaFilter;

  document.getElementById("pc-rancho-badge").textContent =
    `📍 ${nombreRancho} • ${etiquetaArea}`;
  document.getElementById("mob-rancho-badge").textContent =
    `${nombreRancho} • ${etiquetaArea}`;
}

async function mostrarApp(sesion) {
  document.getElementById("login-screen").classList.add("hidden");
  document.getElementById("app-shell").classList.remove("hidden");

  const topbarDate = document.getElementById("pc-topbar-date");
  if (topbarDate) {
    topbarDate.textContent = new Date().toLocaleDateString("es-MX", {
      weekday: "long",
      day: "numeric",
      month: "long",
      year: "numeric",
    });
  }

  actualizarBadgesCabecera();
  actualizarEstadoRedUI();
  document.getElementById("pc-user-name").textContent = sesion.nombre;
  document.getElementById("mob-user-name").textContent = sesion.nombre;

  const rolActual = String(sesion.rol || "").trim().toUpperCase();
  const soloEntradas = esRolSoloEntradas(sesion.rol);
  const soloSalidas = esRolSoloSalidas(sesion.rol);
  const esAdmin = rolActual === "ADMIN";
  const esCompras = rolActual === "COMPRAS";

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

  document.querySelectorAll(".admin-only").forEach((el) => {
    el.classList.toggle("hidden", !esAdmin);
  });

  // Solo COMPRAS y ADMIN ven la bandeja de Compras e Historial
  document.querySelectorAll(".compras-admin-only").forEach((el) => {
    el.classList.toggle("hidden", !(esCompras || esAdmin));
  });

  if (esCompras) {
    document.querySelectorAll(".nav-btn").forEach((btn) => {
      const permitida =
        btn.dataset.view === "compras" || btn.dataset.view === "requisiciones";
      btn.classList.toggle("hidden", !permitida);
    });
    document
      .querySelectorAll(".compras-hide")
      .forEach((el) => el.classList.add("hidden"));
  }

  // Solo Salidas (Linyu): ocultar todas las demás pestañas y botones
  if (soloSalidas) {
    document.querySelectorAll(".nav-btn").forEach((btn) => {
      btn.classList.add("hidden");
    });
    document
      .querySelectorAll(".entradas-only, .admin-only, .compras-admin-only")
      .forEach((el) => el.classList.add("hidden"));
  }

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

  const handleLogout = async () => {
    if (appHooks.scanner) {
      await appHooks.scanner.stopCamera();
      appHooks.scanner.disableUsbScanner();
    }
    cerrarSesion();
    location.reload();
  };
  document.getElementById("btn-logout-pc").onclick = handleLogout;
  document.getElementById("btn-logout-mob").onclick = handleLogout;

  document.querySelectorAll(".nav-btn").forEach((btn) => {
    btn.addEventListener("click", () => cambiarVista(btn.dataset.view));
  });

  if (!soloSalidas) {
    appHooks.scanner = new DualScanner((codigo, source) =>
      procesarCodigoEscaneado(codigo, source),
    );
    appHooks.scanner.enableUsbScanner();
    await actualizarContadorAlertas();
  }

  refrescarIconos();
  if (soloSalidas) {
    cambiarVista("salidas-linyu");
  } else if (soloEntradas) {
    cambiarVista("entradas-lector");
  } else if (esCompras) {
    cambiarVista("compras");
  } else {
    cambiarVista("escaner");
  }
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
  } catch (e) {
    console.warn("No se pudo actualizar contador de alertas:", e);
  }
}

async function cambiarVista(vista) {
  const rolActual = String(state.currentUser?.rol || "").trim().toUpperCase();
  if (esRolSoloSalidas(rolActual)) {
    vista = "salidas-linyu";
  } else if (
    rolActual === "COMPRAS" &&
    vista !== "compras" &&
    vista !== "requisiciones"
  ) {
    vista = "compras";
  }

  if (vista === "entradas-faltantes") {
    vista = "entradas-lector";
  }

  state.activeView = vista;
  window.__conteoRapidoActivo = false;

  const titulosVista = {
    "salidas-linyu": "Salidas de Almacén",
    "entradas-lector": "Lector y Entradas",
    "mis-entradas": "Mis Entradas",
    escaner: "Escáner y Vales",
    "historial-protocolos": "Protocolos Aplicados",
    "historial-vacunas": "Vacunas Aplicadas",
    existencias: "Existencias y Lotes",
    catalogo: "Alta y Carga Masiva",
    kardex: "Kardex / Historial",
    alertas: "Alertas y Reorden",
    requisiciones: "Requisiciones de Compra",
    compras: "Compras e Historial",
    sincronizacion: "Exportar y Sincronizar",
    global: "Global y Reportes",
  };
  const titleEl = document.getElementById("pc-view-title");
  if (titleEl) titleEl.textContent = titulosVista[vista] || vista;

  document.querySelectorAll(".nav-btn").forEach((btn) => {
    const activo = btn.dataset.view === vista;
    const enSidebarPC = Boolean(btn.closest("aside"));

    if (enSidebarPC) {
      btn.classList.toggle("bg-emerald-500/20", activo);
      btn.classList.toggle("text-emerald-300", activo);
      btn.classList.toggle("font-bold", activo);
      btn.classList.toggle("text-slate-400", !activo);
    } else {
      btn.classList.toggle("text-emerald-600", activo);
      btn.classList.toggle("font-bold", activo);
      btn.classList.toggle("text-slate-500", !activo);
    }
  });

  const esVistaConCamara = vista === "escaner" || vista === "entradas-lector";
  if (!esVistaConCamara && appHooks.scanner) {
    await appHooks.scanner.stopCamera();
  }

  const container = document.getElementById("view-container");
  const esAdmin = rolActual === "ADMIN";

  if (vista === "salidas-linyu") renderVistaSalidasLinyu(container);
  if (vista === "entradas-lector") renderVistaEntradasLector(container);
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
  if (vista === "global" && esAdmin) renderVistaGlobalAdmin(container);
  if (vista === "requisiciones") renderVistaRequisiciones(container);
  if (vista === "compras") renderVistaCompras(container);
}
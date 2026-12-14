// js/app.js
import { RANCH_NAMES, state } from "./config.js?v=14";
import { renderVistaCompras } from "./compras.js?v=2";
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
  obtenerAlertasRancho,
} from "./inventory.js?v=15";
import { mostrarToast } from "./ui.js?v=13";
import { appHooks } from "./helpers.js?v=1";
import {
  renderVistaEntradasLector,
  evaluarCodigoParaEntrada,
  renderVistaFaltantesEntradas,
  renderVistaMisEntradas,
} from "./entradas.js?v=1";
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
} from "./vistas-admin.js?v=1";

// Registrar funciones en window para los onclick de index.html
registrarFuncionesGlobalesProtocolosYVacunas();

// Conectar callbacks compartidos
appHooks.cambiarVista = cambiarVista;
appHooks.actualizarContadorAlertas = actualizarContadorAlertas;
appHooks.actualizarBadgesCabecera = actualizarBadgesCabecera;
appHooks.procesarCodigoEscaneado = procesarCodigoEscaneado;
appHooks.evaluarCodigoParaEntrada = evaluarCodigoParaEntrada;
appHooks.intentarSincronizarOffline = intentarSincronizarOffline;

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
    const container = document.getElementById("view-container");
    if (state.activeView === "existencias") renderVistaExistencias(container);
    if (state.activeView === "sincronizacion")
      renderVistaSincronizacion(container);
    if (state.activeView === "mis-entradas") renderVistaMisEntradas(container);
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

  const rolActual = String(sesion.rol || "").trim().toUpperCase();
  const soloEntradas = esRolSoloEntradas(sesion.rol);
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

  // Asegurar que .admin-only SOLO sea visible si el rol es ADMIN
  document.querySelectorAll(".admin-only").forEach((el) => {
    el.classList.toggle("hidden", !esAdmin);
  });

  // Para el rol COMPRAS: ocultar todo el menú excepto el botón de Compras
  if (esCompras) {
    document.querySelectorAll(".nav-btn").forEach((btn) => {
      btn.classList.toggle("hidden", btn.dataset.view !== "compras");
    });
    document
      .querySelectorAll(".compras-hide")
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

  appHooks.scanner = new DualScanner((codigo, source) =>
    procesarCodigoEscaneado(codigo, source),
  );
  appHooks.scanner.enableUsbScanner();

  await actualizarContadorAlertas();
  if (soloEntradas) {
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
  const rolActual = String(state.currentUser?.rol || "").trim().toUpperCase();
  if (rolActual === "COMPRAS" && vista !== "compras") {
    vista = "compras";
  }

  state.activeView = vista;
  window.__conteoRapidoActivo = false;

  document.querySelectorAll(".nav-btn").forEach((btn) => {
    const activo = btn.dataset.view === vista;
    btn.classList.toggle("text-emerald-600", activo);
    btn.classList.toggle("font-semibold", activo);
  });

  const esVistaConCamara = vista === "escaner" || vista === "entradas-lector";
  if (!esVistaConCamara && appHooks.scanner) {
    await appHooks.scanner.stopCamera();
  }

  const container = document.getElementById("view-container");
  const esAdmin = rolActual === "ADMIN";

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
  if (vista === "global" && esAdmin) renderVistaGlobalAdmin(container);
  if (vista === "compras") renderVistaCompras(container);
}
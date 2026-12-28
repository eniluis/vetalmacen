// js/vistas-admin.js
import {
  RANCH_NAMES,
  AREA_NAMES,
  COMPRAS_WHATSAPP,
  CATEGORIAS_ALMACEN,
  state,
} from "./config.js?v=14";
import {
  cargarColaOffline,
  buscarProductoPorCodigo,
  ajustarStockLoteAdmin,
  actualizarProductoCatalogo,
  obtenerExistenciasRancho,
  obtenerHistorialKardex,
  obtenerAlertasRancho,
  obtenerMovimientosPendientes,
  marcarMovimientosExportados,
  obtenerResumenGlobalRanchos,
  obtenerSugerenciaMinMaxRancho,
} from "./inventory.js?v=16";
import { mostrarToast } from "./ui.js?v=13";
import { crearSolicitudDesdeFaltantes } from "./compras.js?v=1";
import {
  appHooks,
  imprimirEtiquetaCodigo,
  formatoMoneda,
  generarUrlWhatsappReorden,
  descargarExcelEstilizado,
  exportarExcelFaltantesCompras,
} from "./helpers.js?v=1";
import { CORRALES_VACUNAS } from "./escaner-vale.js?v=1";

function obtenerCostoUnitarioReal(prod) {
  if (!prod) return 0;
  const costo = Number(prod.costo_unitario || 0);
  const factor = Number(prod.factor_conversion || 1);
  return factor > 0 ? costo / factor : costo;
}

function imprimirReporteExistencias({
  lotes,
  ranchoNombre,
  areaNombre,
  textoFiltro = "",
  catFiltro = "TODAS",
}) {
  const hoy = new Date();

  const lotesOrdenados = [...lotes].sort((a, b) => {
    const nomA = (a.productos_almacen?.nombre || "").trim();
    const nomB = (b.productos_almacen?.nombre || "").trim();
    const cmpNombre = nomA.localeCompare(nomB, "es", { sensitivity: "base" });
    if (cmpNombre !== 0) return cmpNombre;
    return String(a.numero_lote || "").localeCompare(
      String(b.numero_lote || ""),
      "es",
      { sensitivity: "base" },
    );
  });

  const filasImpresion = lotesOrdenados
    .map((l) => {
      const prod = l.productos_almacen || {};
      let estadoCad = l.fecha_caducidad || "Sin caducidad";
      if (l.fecha_caducidad) {
        const dias = Math.ceil(
          (new Date(l.fecha_caducidad) - hoy) / (1000 * 60 * 60 * 24),
        );
        if (dias < 0) estadoCad = `VENCIDO (${l.fecha_caducidad})`;
        else if (dias <= 30) estadoCad = `Próx. ${dias}d (${l.fecha_caducidad})`;
      }

      const ubicacion = [
        prod.principio_activo || "",
        l.ubicacion_anaquel ? `Anaquel: ${l.ubicacion_anaquel}` : "",
      ]
        .filter(Boolean)
        .join(" • ");

      return `
        <tr>
          <td class="mono">${l.codigo_barras || ""}</td>
          <td>
            <div class="prod-nom">${prod.nombre || ""}</div>
            ${ubicacion ? `<div class="prod-sub">${ubicacion}</div>` : ""}
          </td>
          <td>${l.numero_lote || ""}</td>
          <td>${estadoCad}</td>
          <td class="num bold">${l.existencia_actual} ${prod.unidad_medida || ""}</td>
          <td class="check-box"></td>
        </tr>`;
    })
    .join("");

  const fechaImpresion = new Date().toLocaleString("es-MX", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });

  const filtrosAplicados = [
    catFiltro && catFiltro !== "TODAS" ? `Categoría: ${catFiltro}` : "",
    textoFiltro ? `Búsqueda: "${textoFiltro}"` : "",
  ]
    .filter(Boolean)
    .join(" • ");

  const win = window.open("", "_blank", "width=900,height=650");
  if (!win) {
    mostrarToast(
      "Permite las ventanas emergentes para imprimir el reporte.",
      "warning",
    );
    return;
  }

  win.document.write(`
    <!doctype html>
    <html>
    <head>
      <meta charset="UTF-8" />
      <title>Existencias - ${ranchoNombre}</title>
      <style>
        @page {
          size: letter portrait;
          margin: 12mm;
        }
        * {
          box-sizing: border-box;
          margin: 0;
          padding: 0;
        }
        body {
          font-family: Arial, Helvetica, sans-serif;
          color: #0f172a;
          font-size: 11px;
        }
        .header {
          border-bottom: 2px solid #0f172a;
          padding-bottom: 8px;
          margin-bottom: 10px;
          display: flex;
          justify-content: space-between;
          align-items: flex-end;
          gap: 12px;
        }
        .header h1 {
          font-size: 16px;
          font-weight: 800;
        }
        .meta {
          font-size: 10px;
          color: #475569;
          margin-top: 2px;
        }
        .right-meta {
          text-align: right;
          font-size: 10px;
          color: #334155;
        }
        table {
          width: 100%;
          border-collapse: collapse;
        }
        th {
          background: #f1f5f9;
          color: #0f172a;
          font-size: 9.5px;
          text-transform: uppercase;
          text-align: left;
          padding: 6px 7px;
          border: 1px solid #cbd5e1;
        }
        th.num, td.num {
          text-align: right;
        }
        th.check, td.check-box {
          text-align: center;
          width: 72px;
        }
        td {
          padding: 6px 7px;
          border: 1px solid #cbd5e1;
          vertical-align: middle;
        }
        tr:nth-child(even) td {
          background: #fafafa;
        }
        .mono {
          font-family: Consolas, "Courier New", monospace;
          font-size: 10px;
        }
        .prod-nom {
          font-weight: 700;
          color: #0f172a;
        }
        .prod-sub {
          font-size: 9px;
          color: #64748b;
          margin-top: 1px;
        }
        .bold {
          font-weight: 700;
        }
        .check-box {
          height: 22px;
        }
      </style>
    </head>
    <body>
      <div class="header">
        <div>
          <h1>Existencias por Lote — ${ranchoNombre}</h1>
          <div class="meta">${areaNombre} • ${lotes.length} lote(s) listados${filtrosAplicados ? ` • ${filtrosAplicados}` : ""}</div>
        </div>
        <div class="right-meta">
          <div><b>Impreso:</b> ${fechaImpresion}</div>
          <div><b>Usuario:</b> ${state.currentUser?.nombre || ""}</div>
        </div>
      </div>

      <table>
        <thead>
          <tr>
            <th>Código</th>
            <th>Producto / Ubicación</th>
            <th>Lote</th>
            <th>Caducidad</th>
            <th class="num">Existencia</th>
            <th class="check">Revisión</th>
          </tr>
        </thead>
        <tbody>
          ${filasImpresion}
        </tbody>
      </table>

      <script>
        window.onload = function() {
          setTimeout(function() {
            window.print();
            window.close();
          }, 180);
        };
      </script>
    </body>
    </html>
  `);
  win.document.close();
}

function obtenerBadgeAreaHtml(area) {
  const a = String(area || "FARMACIA").toUpperCase();
  if (a === "ALMACEN") {
    return '<span class="inline-flex items-center px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-amber-50 text-amber-800 border border-amber-200">ALMACÉN</span>';
  }
  if (a === "MANTENIMIENTO") {
    return '<span class="inline-flex items-center px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-blue-50 text-blue-700 border border-blue-200">MANTENIMIENTO</span>';
  }
  if (a === "LIMPIEZA") {
    return '<span class="inline-flex items-center px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-cyan-50 text-cyan-800 border border-cyan-200">LIMPIEZA</span>';
  }
  return '<span class="inline-flex items-center px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-[#ECFDF5] text-[#059669] border border-emerald-200">FARMACIA</span>';
}

function obtenerSemaforoFefo(fechaCaducidad, hoy) {
  if (!fechaCaducidad) {
    return '<span class="inline-flex items-center px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-slate-100 text-slate-500">N/A</span>';
  }
  const dias = Math.ceil(
    (new Date(fechaCaducidad) - hoy) / (1000 * 60 * 60 * 24),
  );
  if (dias < 0) {
    return `<span class="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-red-100 text-red-800 border border-red-200 tabular-nums"><span class="w-1.5 h-1.5 rounded-full bg-red-600"></span>Vencido • ${fechaCaducidad}</span>`;
  }
  if (dias <= 30) {
    return `<span class="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-red-50 text-red-700 border border-red-200 tabular-nums"><span class="w-1.5 h-1.5 rounded-full bg-red-500"></span>${fechaCaducidad} • ${dias} d</span>`;
  }
  if (dias <= 90) {
    return `<span class="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-amber-50 text-amber-800 border border-amber-200 tabular-nums"><span class="w-1.5 h-1.5 rounded-full bg-amber-500"></span>${fechaCaducidad} • ${dias} d</span>`;
  }
  return `<span class="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-[#ECFDF5] text-[#059669] border border-emerald-200 tabular-nums"><span class="w-1.5 h-1.5 rounded-full bg-[#10B981]"></span>${fechaCaducidad} • Vigente</span>`;
}

// ============================================================================
// EXISTENCIAS + MODO CONTEO RÁPIDO GUIADO POR ESCÁNER
// ============================================================================
export async function renderVistaExistencias(container) {
  window.__conteoRapidoActivo = false;
  container.innerHTML = `<p class="text-slate-500 text-sm">Cargando inventario...</p>`;
  const ranchoNombre = RANCH_NAMES[state.activeRanchId] || state.activeRanchId;
  const areaNombre =
    AREA_NAMES[state.activeAreaFilter] || state.activeAreaFilter;
  const esAdmin =
    state.currentUser &&
    String(state.currentUser.rol || "").trim().toUpperCase() === "ADMIN";

  try {
    const lotes = await obtenerExistenciasRancho(
      state.activeRanchId,
      state.activeAreaFilter,
    );

    if (!lotes.length) {
      container.innerHTML = `<div class="bg-white p-6 rounded-2xl text-center text-slate-400">No hay existencias registradas en ${ranchoNombre} (${areaNombre}).</div>`;
      return;
    }

    lotes.sort((a, b) => {
      const nomA = (a.productos_almacen?.nombre || "").trim();
      const nomB = (b.productos_almacen?.nombre || "").trim();
      const cmpNombre = nomA.localeCompare(nomB, "es", { sensitivity: "base" });
      if (cmpNombre !== 0) return cmpNombre;
      return String(a.numero_lote || "").localeCompare(
        String(b.numero_lote || ""),
        "es",
        { sensitivity: "base" },
      );
    });

    const proveedoresUnicos = Array.from(
      new Set(
        lotes
          .map((l) =>
            String(l.productos_almacen?.proveedor_default || "").trim(),
          )
          .filter(Boolean),
      ),
    ).sort((a, b) => a.localeCompare(b, "es"));

    const hoy = new Date();
    const filas = lotes
      .map((l) => {
        const prod = l.productos_almacen || {};
        const areaLote = String(l.area || prod.area || "FARMACIA").toUpperCase();
        const nombreEscapado = (prod.nombre || "").replace(/"/g, "");
        const badgeCaducidad = obtenerSemaforoFefo(l.fecha_caducidad, hoy);
        const badgeArea = obtenerBadgeAreaHtml(areaLote);
        const provInfo =
          areaLote === "FARMACIA" && prod.proveedor_default
            ? ` • 🏭 ${prod.proveedor_default}`
            : "";

        const btnAdminHtml = esAdmin
          ? `
              <button type="button" data-lote-id="${l.id_lote_interno}" data-code="${l.codigo_barras}" data-area="${areaLote}" data-nombre="${nombreEscapado}" data-actual="${l.existencia_actual}"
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
            <tr class="border-b border-slate-100 hover:bg-slate-50" data-cat="${prod.categoria || ""}" data-area="${areaLote}">
              <td class="py-3 px-4 font-mono text-xs tabular-nums">${l.codigo_barras}</td>
              <td class="py-3 px-4">
                <div class="font-semibold text-slate-800 flex flex-wrap items-center gap-1.5">${badgeArea}<span>${prod.nombre || ""}</span></div>
                <div class="text-xs text-slate-400">${prod.principio_activo || ""} ${l.ubicacion_anaquel ? `• 📍 ${l.ubicacion_anaquel}` : ""}${provInfo}</div>
              </td>
              <td class="py-3 px-4 text-xs font-mono">${l.numero_lote}</td>
              <td class="py-3 px-4 text-xs">${badgeCaducidad}</td>
              <td class="py-3 px-4 font-bold text-[#059669] tabular-nums">${l.existencia_actual} ${prod.unidad_medida || ""}</td>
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
      '<option value="TODAS">Todas las categorías</option>',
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
                <button type="button" id="btn-iniciar-conteo-rapido" class="bg-amber-500 hover:bg-amber-600 text-slate-950 text-xs font-bold px-3.5 py-1.5 rounded-xl cursor-pointer">
                    📋 Conteo Rápido (Escáner)
                </button>
                <button type="button" id="btn-imprimir-existencias" class="bg-slate-800 hover:bg-slate-900 text-white text-xs font-bold px-3.5 py-1.5 rounded-xl cursor-pointer">
                    🖨️ Imprimir Existencias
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

    document
      .getElementById("btn-imprimir-existencias")
      .addEventListener("click", () => {
        const textoActual =
          document.getElementById("filtro-existencias-txt")?.value.trim() ||
          "";
        const catActual =
          document.getElementById("filtro-existencias-cat")?.value || "TODAS";
        const q = textoActual.toLowerCase();

        const lotesFiltrados = lotes.filter((l) => {
          const prod = l.productos_almacen || {};
          const textoFila = [
            l.codigo_barras || "",
            prod.nombre || "",
            prod.principio_activo || "",
            l.numero_lote || "",
            l.ubicacion_anaquel || "",
          ]
            .join(" ")
            .toLowerCase();

          const matchTxt = !q || textoFila.includes(q);
          const matchCat = catActual === "TODAS" || prod.categoria === catActual;
          return matchTxt && matchCat;
        });

        if (!lotesFiltrados.length) {
          mostrarToast(
            "No hay existencias que coincidan con el filtro actual para imprimir.",
            "warning",
          );
          return;
        }

        imprimirReporteExistencias({
          lotes: lotesFiltrados,
          ranchoNombre,
          areaNombre,
          textoFiltro: textoActual,
          catFiltro: catActual,
        });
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
            await appHooks.actualizarContadorAlertas();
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

          const esFarmaciaProd =
            String(prod.area || "FARMACIA").toUpperCase() === "FARMACIA";
          const datalistProvs = proveedoresUnicos
            .map((pv) => `<option value="${pv.replace(/"/g, "")}"></option>`)
            .join("");

          const editBox = document.getElementById("admin-edit-box");
          editBox.innerHTML = `
            <form id="form-admin-edit-prod" class="bg-amber-50 border border-amber-300 p-4 rounded-2xl space-y-3">
              <div class="flex justify-between items-center">
                <h3 class="font-bold text-sm text-amber-950">✏️ Editar Ficha de Catálogo (${prod.codigo_barras})</h3>
                <button type="button" id="btn-cancel-edit" class="text-xs text-slate-600 hover:underline">Cerrar</button>
              </div>
              <div class="grid grid-cols-1 md:grid-cols-7 gap-3">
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
                ${
                  esFarmaciaProd
                    ? `<div>
                        <label class="block text-[11px] font-semibold text-emerald-800 mb-1">Proveedor Habitual</label>
                        <input id="edit-proveedor" type="text" list="datalist-provs-admin" value="${prod.proveedor_default || ""}" placeholder="Ej. Lapisa / Pisa" class="w-full rounded-xl border border-emerald-300 bg-white px-3 py-2 text-xs" />
                        <datalist id="datalist-provs-admin">${datalistProvs}</datalist>
                      </div>`
                    : ""
                }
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
              const payloadEdit = {
                nombre: document.getElementById("edit-nombre").value.trim(),
                principio_activo: document
                  .getElementById("edit-principio")
                  .value.trim(),
                categoria: document.getElementById("edit-cat").value,
                unidad_medida: prod.unidad_medida,
                stock_minimo: document.getElementById("edit-min").value,
                stock_maximo: document.getElementById("edit-max").value,
                costo_unitario: document.getElementById("edit-costo").value,
              };
              const inpProv = document.getElementById("edit-proveedor");
              if (inpProv) {
                payloadEdit.proveedor_default = inpProv.value.trim();
              }

              await actualizarProductoCatalogo(prod.codigo_barras, payloadEdit);
              mostrarToast("Producto actualizado correctamente.", "success");
              await appHooks.actualizarContadorAlertas();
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

function renderModoConteoRapido(container, lotesRancho) {
  window.__conteoRapidoActivo = true;
  const ranchoNombre = RANCH_NAMES[state.activeRanchId] || state.activeRanchId;
  const esAdmin =
    state.currentUser &&
    String(state.currentUser.rol || "").trim().toUpperCase() === "ADMIN";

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

        let badgeDiff = '<span class="text-slate-400 text-[11px]">Pendiente</span>';
        if (fueContado) {
          if (diff === 0)
            badgeDiff = '<span class="bg-emerald-100 text-emerald-800 px-2 py-0.5 rounded font-bold text-[11px]">✓ Cuadrado</span>';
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
              ? '<button type="button" id="btn-aplicar-ajustes-conteo" disabled class="bg-amber-400 hover:bg-amber-300 disabled:bg-slate-700 disabled:text-slate-400 text-slate-950 text-xs font-bold px-4 py-2.5 rounded-xl">⚖️ Aplicar 0 Ajuste(s) al Inventario</button>'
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
    const scanner = appHooks.scanner;
    if (scanner && scanner.isCameraRunning) {
      await scanner.stopCamera();
      box.classList.add("hidden");
      btnCamConteo.textContent = "📷 Cámara";
    } else if (scanner) {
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
      const scanner = appHooks.scanner;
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
      const scanner = appHooks.scanner;
      if (scanner && scanner.isCameraRunning) await scanner.stopCamera();
      mostrarToast(
        `Se aplicaron ${pendientesAjuste.length} ajuste(s) correctamente.`,
        "success",
      );
      await appHooks.actualizarContadorAlertas();
      renderVistaExistencias(container);
    });
  }
}

// ============================================================================
// KARDEX / HISTORIAL DE MOVIMIENTOS Y AUDITORÍA
// ============================================================================
export async function renderVistaKardex(container) {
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
        return '<span class="bg-emerald-100 text-emerald-800 px-2 py-0.5 rounded font-bold text-[11px]">ENTRADA</span>';
      if (t === "SALIDA")
        return '<span class="bg-blue-100 text-blue-800 px-2 py-0.5 rounded font-bold text-[11px]">SALIDA</span>';
      if (t === "MERMA")
        return '<span class="bg-red-100 text-red-800 px-2 py-0.5 rounded font-bold text-[11px]">MERMA</span>';
      return `<span class="bg-amber-100 text-amber-900 px-2 py-0.5 rounded font-bold text-[11px]">${t}</span>`;
    };

    const filas = movs
      .map((m) => {
        const prod = m.productos_almacen || {};
        const lote = m.inventario_lotes || {};
        const valorMov =
          Number(m.cantidad || 0) * obtenerCostoUnitarioReal(prod);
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
// ALERTAS DE BAJO STOCK + PEDIDO SEMANAL (LUNES) CON CANTIDAD EDITABLE
// ============================================================================
let filtroAlertasRancho = null;
let filtroAlertasArea = null;
let modoTabAlertas = "URGENTE"; // "URGENTE" | "SEMANAL"

export async function renderVistaAlertas(container) {
  const esAdmin =
    state.currentUser &&
    String(state.currentUser.rol || "").trim().toUpperCase() === "ADMIN";

  const ranchoSel = esAdmin
    ? filtroAlertasRancho || state.activeRanchId
    : state.activeRanchId;
  const areaSel = esAdmin
    ? filtroAlertasArea || state.activeAreaFilter || "TODAS"
    : state.activeAreaFilter;

  if (esAdmin) {
    filtroAlertasRancho = ranchoSel;
    filtroAlertasArea = areaSel;
  }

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
    <option value="LIMPIEZA" ${areaSel === "LIMPIEZA" ? "selected" : ""}>🧼 Limpieza y Saneamiento</option>
  `;

  const bloqueFiltroAdmin = esAdmin
    ? `
      <div class="bg-white p-4 rounded-2xl shadow-sm border border-slate-200 flex flex-col md:flex-row md:items-center justify-between gap-3">
        <div>
          <h2 class="font-bold text-base text-slate-900">🎛️ Filtro de Alertas (Admin)</h2>
          <p class="text-xs text-slate-500">Consulta alertas y pedido semanal de cualquier rancho y área sin cambiar tu sesión activa.</p>
        </div>
        <div class="flex flex-wrap items-center gap-2">
          <select id="filtro-alertas-rancho" class="rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-bold text-slate-800">
            ${opcionesRancho}
          </select>
          <select id="filtro-alertas-area" class="rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-bold text-slate-800">
            ${opcionesArea}
          </select>
        </div>
      </div>`
    : "";

  container.innerHTML = `<p class="text-slate-500 text-sm">Analizando existencias, pedido semanal y caducidades en ${ranchoNombre} (${areaNombre})...</p>`;

  try {
    const {
      bajoStock: bajoStockRaw,
      pedidoSemanal: pedidoSemanalRaw = [],
      caducidades,
    } = await obtenerAlertasRancho(ranchoSel, areaSel);

    const ordenarAZ = (lista) =>
      [...lista].sort((a, b) =>
        String(a.nombre || "")
          .trim()
          .localeCompare(String(b.nombre || "").trim(), "es", {
            sensitivity: "base",
          }),
      );

    const urgentesOrdenados = ordenarAZ(bajoStockRaw);
    const semanalesOrdenados = ordenarAZ(pedidoSemanalRaw);
    const esSemanal = modoTabAlertas === "SEMANAL";
    const bajoStock = esSemanal ? semanalesOrdenados : urgentesOrdenados;

    const htmlBajoStock = bajoStock.length
      ? bajoStock
          .map((p) => {
            const maxNum = Number(p.stock_maximo || 0);
            const pedirNum = Number(p.cantidad_pedir || 0);
            const esUrgente = Number(p.stock_total) <= Number(p.stock_minimo);
            const urlIndiv = generarUrlWhatsappReorden(
              p,
              p.stock_total,
              ranchoSel,
            );
            const provTag =
              p.area === "FARMACIA" && p.proveedor_default
                ? ` • 🏭 ${p.proveedor_default}`
                : "";
            const searchKey = `${p.nombre || ""} ${p.codigo_barras || ""} ${p.principio_activo || ""} ${p.proveedor_default || ""}`
              .toLowerCase()
              .replace(/"/g, "");

            const cardColor = esUrgente
              ? "border-red-200 bg-red-50/60"
              : "border-amber-200 bg-amber-50/50";
            const stockColor = esUrgente ? "text-red-600" : "text-amber-800";

            return `
            <div data-card-bajo-stock="${p.codigo_barras}" data-search="${searchKey}"
              class="card-bajo-stock p-3.5 border ${cardColor} rounded-xl flex items-start justify-between gap-3 transition">
              <div class="flex items-start gap-2.5 min-w-0">
                <input type="checkbox" checked data-chk-code="${p.codigo_barras}"
                  class="chk-bajo-stock mt-1 w-4 h-4 accent-emerald-600 rounded cursor-pointer shrink-0" />
                <div class="min-w-0">
                  <div class="font-bold text-slate-900 text-sm flex flex-wrap items-center gap-1.5">
                    ${esAdmin ? obtenerBadgeAreaHtml(p.area) : ""}
                    ${!esUrgente ? '<span class="text-[10px] font-bold bg-amber-200 text-amber-900 px-1.5 py-0.5 rounded">RESURTIR</span>' : ""}
                    <span>${p.nombre}</span>
                  </div>
                  <div class="text-xs text-slate-500 font-mono mt-0.5">
                    ${p.codigo_barras} • Mín: ${p.stock_minimo}${maxNum > 0 ? ` • Máx: ${maxNum}` : ""} ${p.unidad_medida}${provTag}
                  </div>
                  <div class="mt-1.5 inline-flex flex-wrap items-center gap-1.5 bg-emerald-50 border border-emerald-200 px-2 py-1 rounded-lg text-xs">
                    <span class="font-bold text-emerald-900">📦 Pedir:</span>
                    <input
                      type="number"
                      step="any"
                      min="0"
                      data-pedir-code="${p.codigo_barras}"
                      value="${pedirNum}"
                      class="input-pedir-cant w-20 text-center font-extrabold text-emerald-900 bg-white border border-emerald-300 rounded-md px-1.5 py-0.5 outline-none focus:border-emerald-600 focus:ring-1 focus:ring-emerald-300"
                    />
                    <span class="font-semibold text-emerald-800">${p.unidad_medida}</span>
                    ${pedirNum > 0 ? `<span class="text-[10px] text-slate-500">(Sug. Máx: ${pedirNum})</span>` : ""}
                  </div>
                  <div id="sug-minmax-${p.codigo_barras}" class="mt-1.5"></div>
                </div>
              </div>
              <div class="text-right space-y-1 shrink-0">
                <span class="text-base font-extrabold ${stockColor} block tabular-nums">${p.stock_total} ${p.unidad_medida}</span>
                <div class="flex items-center justify-end gap-2">
                  <a href="${urlIndiv}" target="_blank" rel="noopener"
                    class="text-[11px] bg-green-600 hover:bg-green-700 text-white font-semibold px-2 py-1 rounded-md">
                    📲 Pedir
                  </a>
                  <button data-code="${p.codigo_barras}" data-rancho="${ranchoSel}" class="btn-ir-producto text-xs text-emerald-700 font-semibold hover:underline cursor-pointer">
                    + Surtir
                  </button>
                </div>
              </div>
            </div>`;
          })
          .join("")
      : `<p class="text-sm text-slate-400">No hay productos por pedir en esta vista para ${ranchoNombre}.</p>`;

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
                  <button data-code="${l.codigo_barras}" data-rancho="${ranchoSel}" class="btn-ir-producto block ml-auto text-xs text-slate-700 font-semibold hover:underline mt-1 cursor-pointer">
                    Dar salida / merma
                  </button>
                </div>
              </div>`;
          })
          .join("")
      : `<p class="text-sm text-slate-400">No hay lotes vencidos ni próximos a caducar en los próximos 30 días en ${ranchoNombre}.</p>`;

    container.innerHTML = `
      <div class="space-y-6">
        ${bloqueFiltroAdmin}

        <div class="bg-white p-5 rounded-2xl shadow-sm border border-slate-200 space-y-4">
          <div class="flex flex-wrap items-center gap-2 border-b border-slate-100 pb-3">
            <button type="button" id="tab-alertas-urgente"
              class="px-4 py-2 rounded-xl text-xs font-extrabold transition cursor-pointer ${!esSemanal ? "bg-red-600 text-white shadow-xs" : "bg-slate-100 text-slate-700 hover:bg-slate-200"}">
              🚨 Bajo Stock Urgente (${urgentesOrdenados.length})
            </button>
            <button type="button" id="tab-alertas-semanal"
              class="px-4 py-2 rounded-xl text-xs font-extrabold transition cursor-pointer ${esSemanal ? "bg-amber-500 text-slate-950 shadow-xs" : "bg-slate-100 text-slate-700 hover:bg-slate-200"}">
              📦 Pedido Semanal — Lunes (${semanalesOrdenados.length})
            </button>
          </div>

          <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h2 class="font-bold text-lg text-slate-800">
                ${esSemanal ? `📦 Pedido Semanal (Hasta Máximo) — ${ranchoNombre}` : `🚨 Productos con Bajo Stock — ${ranchoNombre}`}
              </h2>
              <p class="text-xs text-slate-500">
                ${areaNombre} • ${esSemanal ? "Todos los productos debajo de su stock máximo para resurtir el lunes. Puedes ajustar la cantidad a pedir antes de exportar." : "Productos en o por debajo de su stock mínimo. Puedes ajustar la cantidad a pedir antes de exportar."}
              </p>
            </div>
            <div class="flex flex-wrap gap-2">
              ${
                bajoStock.length
                  ? `<button type="button" id="btn-calcular-minmax-temporada"
                      class="inline-flex items-center justify-center gap-2 bg-slate-800 hover:bg-slate-900 text-white text-xs font-bold px-4 py-2.5 rounded-xl shadow-xs cursor-pointer transition">
                      📊 Calcular Mín/Máx Temporada
                    </button>`
                  : ""
              }
              ${
                bajoStock.length
                  ? `<button type="button" id="btn-descargar-excel-faltantes"
                      class="inline-flex items-center justify-center gap-2 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold px-4 py-2.5 rounded-xl shadow-xs cursor-pointer transition">
                      📊 Descargar Excel de Pedido (${bajoStock.length})
                    </button>`
                  : ""
              }
              ${
                bajoStock.length
                  ? `<button type="button" id="btn-crear-solicitud-alertas"
                      class="inline-flex items-center justify-center gap-2 bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold px-4 py-2.5 rounded-xl shadow-xs cursor-pointer transition">
                      🧾 Generar Solicitud (${bajoStock.length})
                    </button>`
                  : ""
              }
            </div>
          </div>

          ${
            bajoStock.length
              ? `<div class="flex flex-col sm:flex-row sm:items-center justify-between gap-2 bg-slate-50 p-3 rounded-xl border border-slate-200">
                  <div class="flex-1">
                    <input id="buscador-alertas-bajo-stock" type="text"
                      placeholder="🔍 Buscar producto por nombre, principio activo, proveedor o código..."
                      class="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-medium focus:border-emerald-600 focus:outline-none" />
                  </div>
                  <div class="flex flex-wrap items-center gap-2 text-xs">
                    <span id="contador-seleccion-alertas" class="font-bold text-slate-700 px-2">
                      ${bajoStock.length} de ${bajoStock.length} seleccionados
                    </span>
                    <button type="button" id="btn-sel-todos-alertas"
                      class="bg-white hover:bg-slate-100 text-slate-800 border border-slate-300 font-semibold px-2.5 py-1.5 rounded-lg cursor-pointer">
                      ☑️ Marcar visibles
                    </button>
                    <button type="button" id="btn-desel-todos-alertas"
                      class="bg-white hover:bg-slate-100 text-slate-600 border border-slate-300 font-semibold px-2.5 py-1.5 rounded-lg cursor-pointer">
                      ⬜ Desmarcar visibles
                    </button>
                  </div>
                </div>`
              : ""
          }

          <div id="grid-bajo-stock" class="grid grid-cols-1 md:grid-cols-2 gap-3">${htmlBajoStock}</div>
        </div>

        <div class="bg-white p-5 rounded-2xl shadow-sm border border-slate-200 space-y-4">
          <div class="border-b border-slate-100 pb-3">
            <h2 class="font-bold text-lg text-slate-800">⏳ Alertas de Caducidad (Próximos 30 días) — ${ranchoNombre}</h2>
            <p class="text-xs text-slate-500">${areaNombre} • Lotes prioritarios para usar o dar de baja por merma.</p>
          </div>
          <div class="grid grid-cols-1 md:grid-cols-2 gap-3">${htmlCaducidades}</div>
        </div>
      </div>
    `;

    document
      .getElementById("tab-alertas-urgente")
      ?.addEventListener("click", () => {
        modoTabAlertas = "URGENTE";
        renderVistaAlertas(container);
      });

    document
      .getElementById("tab-alertas-semanal")
      ?.addEventListener("click", () => {
        modoTabAlertas = "SEMANAL";
        renderVistaAlertas(container);
      });

    const obtenerSeleccionadosBajoStock = () => {
      const codigosMarcados = new Set();
      container.querySelectorAll(".chk-bajo-stock:checked").forEach((chk) => {
        codigosMarcados.add(chk.dataset.chkCode);
      });

      return bajoStock
        .filter((p) => codigosMarcados.has(p.codigo_barras))
        .map((p) => {
          const inp = container.querySelector(
            `.input-pedir-cant[data-pedir-code="${p.codigo_barras}"]`,
          );
          const cantEditada = inp ? Number(inp.value) : Number(p.cantidad_pedir || 0);
          return {
            ...p,
            cantidad_pedir:
              isNaN(cantEditada) || cantEditada < 0 ? 0 : cantEditada,
          };
        });
    };

    const refrescarContadoresSeleccion = () => {
      const sel = obtenerSeleccionadosBajoStock();
      const totalSel = sel.length;

      const lblCount = document.getElementById("contador-seleccion-alertas");
      if (lblCount) {
        lblCount.textContent = `${totalSel} de ${bajoStock.length} seleccionados`;
      }

      const btnExcel = document.getElementById("btn-descargar-excel-faltantes");
      if (btnExcel) {
        btnExcel.textContent = `📊 Descargar Excel de Pedido (${totalSel})`;
      }

      const btnSol = document.getElementById("btn-crear-solicitud-alertas");
      if (btnSol) {
        btnSol.textContent = `🧾 Generar Solicitud (${totalSel})`;
      }

      container.querySelectorAll(".card-bajo-stock").forEach((card) => {
        const chk = card.querySelector(".chk-bajo-stock");
        if (chk && chk.checked) {
          card.classList.remove("opacity-60");
        } else {
          card.classList.add("opacity-60");
        }
      });
    };

    container.querySelectorAll(".chk-bajo-stock").forEach((chk) => {
      chk.addEventListener("change", refrescarContadoresSeleccion);
    });

    container.querySelectorAll(".input-pedir-cant").forEach((inp) => {
      inp.addEventListener("input", () => {
        const code = inp.dataset.pedirCode;
        const prod = bajoStock.find((item) => item.codigo_barras === code);
        if (!prod) return;

        const card = inp.closest(".card-bajo-stock");
        const linkWa = card?.querySelector('a[href*="wa.me"], a[href*="whatsapp"]');
        if (!linkWa) return;

        const val = Number(inp.value);
        const prodEditado = {
          ...prod,
          cantidad_pedir: isNaN(val) || val < 0 ? 0 : val,
        };
        linkWa.href = generarUrlWhatsappReorden(
          prodEditado,
          prod.stock_total,
          ranchoSel,
        );
      });
    });

    document
      .getElementById("buscador-alertas-bajo-stock")
      ?.addEventListener("input", (e) => {
        const q = e.target.value.toLowerCase().trim();
        container.querySelectorAll(".card-bajo-stock").forEach((card) => {
          const match = !q || (card.dataset.search || "").includes(q);
          card.style.display = match ? "" : "none";
        });
      });

    document
      .getElementById("btn-sel-todos-alertas")
      ?.addEventListener("click", () => {
        container.querySelectorAll(".card-bajo-stock").forEach((card) => {
          if (card.style.display !== "none") {
            const chk = card.querySelector(".chk-bajo-stock");
            if (chk) chk.checked = true;
          }
        });
        refrescarContadoresSeleccion();
      });

    document
      .getElementById("btn-desel-todos-alertas")
      ?.addEventListener("click", () => {
        container.querySelectorAll(".card-bajo-stock").forEach((card) => {
          if (card.style.display !== "none") {
            const chk = card.querySelector(".chk-bajo-stock");
            if (chk) chk.checked = false;
          }
        });
        refrescarContadoresSeleccion();
      });

    if (esAdmin) {
      document
        .getElementById("filtro-alertas-rancho")
        ?.addEventListener("change", (e) => {
          filtroAlertasRancho = e.target.value;
          renderVistaAlertas(container);
        });

      document
        .getElementById("filtro-alertas-area")
        ?.addEventListener("change", (e) => {
          filtroAlertasArea = e.target.value;
          renderVistaAlertas(container);
        });
    }

    document
      .getElementById("btn-descargar-excel-faltantes")
      ?.addEventListener("click", () => {
        const seleccionados = obtenerSeleccionadosBajoStock();
        if (!seleccionados.length) {
          mostrarToast(
            "Selecciona al menos un producto para descargar el Excel.",
            "warning",
          );
          return;
        }
        exportarExcelFaltantesCompras({
          bajoStock: seleccionados,
          ranchoNombre,
          areaNombre,
          ranchoCode: ranchoSel,
        });
      });

    document
      .getElementById("btn-crear-solicitud-alertas")
      ?.addEventListener("click", async (ev) => {
        const seleccionados = obtenerSeleccionadosBajoStock();
        if (!seleccionados.length) {
          mostrarToast(
            "Selecciona al menos un producto para generar la solicitud.",
            "warning",
          );
          return;
        }

        const btnSol = ev.currentTarget;
        if (typeof crearSolicitudDesdeFaltantes === "function") {
          btnSol.disabled = true;
          btnSol.textContent = "Generando solicitud...";
          try {
            await crearSolicitudDesdeFaltantes(
              ranchoSel,
              areaSel,
              seleccionados,
            );
          } finally {
            btnSol.disabled = false;
            refrescarContadoresSeleccion();
          }
        }
      });

    document
      .getElementById("btn-calcular-minmax-temporada")
      ?.addEventListener("click", async (ev) => {
        const btnCalc = ev.currentTarget;
        btnCalc.disabled = true;
        btnCalc.textContent = "Calculando consumo (15d/60d)...";

        try {
          const mapaSug = await obtenerSugerenciaMinMaxRancho({
            idRancho: ranchoSel,
            area: areaSel,
          });

          let conSugerencia = 0;

          for (const p of bajoStock) {
            const box = document.getElementById(`sug-minmax-${p.codigo_barras}`);
            if (!box) continue;

            const sug = mapaSug.get(p.codigo_barras);
            if (!sug) {
              box.innerHTML =
                '<span class="text-[11px] text-slate-400">Sin salidas registradas en los últimos 60 días</span>';
              continue;
            }

            conSugerencia++;
            const badgeTendencia =
              sug.tendencia === "ALZA"
                ? '<span class="text-amber-800 font-bold">📈 Temporada alta</span>'
                : sug.tendencia === "BAJA"
                  ? '<span class="text-blue-700 font-bold">📉 Temporada baja</span>'
                  : '<span class="text-slate-600 font-bold">➡️ Ritmo estable</span>';

            box.innerHTML = `
              <div class="inline-flex flex-wrap items-center gap-2 bg-amber-50 border border-amber-200 rounded-lg px-2.5 py-1 text-[11px]">
                ${badgeTendencia}
                <span class="text-slate-700">Sugerido: <b>Mín ${sug.min_sugerido}</b> • <b>Máx ${sug.max_sugerido}</b></span>
                ${
                  esAdmin
                    ? `<button type="button"
                        data-code="${p.codigo_barras}"
                        data-min="${sug.min_sugerido}"
                        data-max="${sug.max_sugerido}"
                        class="btn-aplicar-minmax bg-slate-900 hover:bg-emerald-700 text-white font-bold px-2 py-0.5 rounded cursor-pointer">
                        Aplicar
                      </button>`
                    : ""
                }
              </div>`;
          }

          container.querySelectorAll(".btn-aplicar-minmax").forEach((b) => {
            b.addEventListener("click", async () => {
              const prodTarget = bajoStock.find(
                (item) => item.codigo_barras === b.dataset.code,
              );
              if (!prodTarget) return;

              b.disabled = true;
              b.textContent = "Guardando...";
              try {
                await actualizarProductoCatalogo(prodTarget.codigo_barras, {
                  nombre: prodTarget.nombre,
                  principio_activo: prodTarget.principio_activo || "",
                  categoria: prodTarget.categoria,
                  unidad_medida: prodTarget.unidad_medida,
                  stock_minimo: Number(b.dataset.min),
                  stock_maximo: Number(b.dataset.max),
                  costo_unitario: Number(prodTarget.costo_unitario || 0),
                });
                mostrarToast(
                  `Mín/Máx actualizado para ${prodTarget.nombre} (${b.dataset.min} / ${b.dataset.max}).`,
                  "success",
                );
                await appHooks.actualizarContadorAlertas();
                renderVistaAlertas(container);
              } catch (errUpd) {
                mostrarToast(errUpd.message, "error");
                b.disabled = false;
                b.textContent = "Aplicar";
              }
            });
          });

          mostrarToast(
            `Cálculo listo: ${conSugerencia} producto(s) con historial de salidas.`,
            "info",
          );
        } catch (errCalc) {
          mostrarToast(errCalc.message, "error");
        } finally {
          btnCalc.disabled = false;
          btnCalc.textContent = "📊 Calcular Mín/Máx Temporada";
        }
      });

    container.querySelectorAll(".btn-ir-producto").forEach((btn) => {
      btn.addEventListener("click", () => {
        if (
          esAdmin &&
          btn.dataset.rancho &&
          btn.dataset.rancho !== state.activeRanchId
        ) {
          state.activeRanchId = btn.dataset.rancho;
          appHooks.actualizarBadgesCabecera();
        }
        if (
          esAdmin &&
          areaSel !== "TODAS" &&
          areaSel !== state.activeAreaFilter
        ) {
          state.activeAreaFilter = areaSel;
          appHooks.actualizarBadgesCabecera();
        }
        appHooks.procesarCodigoEscaneado(btn.dataset.code, "MANUAL");
      });
    });
  } catch (err) {
    container.innerHTML = `<div class="bg-red-50 text-red-600 p-4 rounded-xl text-sm">Error al cargar alertas: ${err.message}</div>`;
  }
}

// ============================================================================
// EXPORTACIÓN EXCEL (.XLSX) CON HOJAS SEPARADAS POR CORRAL Y COLA OFFLINE
// ============================================================================
export async function renderVistaSincronizacion(container) {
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
  if (btnSync && typeof appHooks.intentarSincronizarOffline === "function") {
    btnSync.addEventListener("click", appHooks.intentarSincronizarOffline);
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
        const costo = obtenerCostoUnitarioReal(prod);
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
// TABLERO GLOBAL + DASHBOARD DE CONSUMO Y COSTOS (ADMIN)
// ============================================================================
export async function renderVistaGlobalAdmin(container) {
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
        Number(l.existencia_actual) * obtenerCostoUnitarioReal(p);
      valorInventarioGlobal += importe;
      if ((l.area || "FARMACIA") === "ALMACEN") valorAlmacenGlobal += importe;
      else valorFarmaciaGlobal += importe;
    }

    for (const m of movsRecientes) {
      const p = mapaProd.get(m.codigo_barras);
      const costo = obtenerCostoUnitarioReal(p);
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
              acc + Number(l.existencia_actual) * obtenerCostoUnitarioReal(p)
            );
          }, 0);
        const valAlm = lotesRancho
          .filter((l) => l.area === "ALMACEN")
          .reduce((acc, l) => {
            const p = mapaProd.get(l.codigo_barras);
            return (
              acc + Number(l.existencia_actual) * obtenerCostoUnitarioReal(p)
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

        const costoReal = obtenerCostoUnitarioReal(p);
        const valorTotalProd = sumaGlobal * costoReal;

        return `
          <tr class="border-b border-slate-100 hover:bg-slate-50 text-xs">
            <td class="py-3 px-4">
              <div class="font-bold text-slate-900">
                <span class="text-[10px] px-1.5 py-0.5 rounded mr-1 ${p.area === "ALMACEN" ? "bg-amber-100 text-amber-800" : "bg-emerald-100 text-emerald-800"}">${p.area || "FARMACIA"}</span>
                ${p.nombre}
              </div>
              <div class="text-[11px] text-slate-400 font-mono">${p.codigo_barras} • ${p.unidad_medida} • Costo: ${formatoMoneda(costoReal)}${Number(p.factor_conversion || 1) > 1 ? ` (Envase: ${formatoMoneda(p.costo_unitario)} / ${p.factor_conversion})` : ""}</div>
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
                : '<p class="text-xs text-slate-400">Sin consumos valorizados en los últimos 30 días.</p>'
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
                : '<p class="text-xs text-slate-400">Aún no hay salidas registradas en los últimos 30 días.</p>'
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

        appHooks.actualizarBadgesCabecera();
        mostrarToast(
          `Cambiado a ${RANCH_NAMES[nuevoRancho] || nuevoRancho}`,
          "success",
        );
        await appHooks.actualizarContadorAlertas();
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
// js/protocolos-vacunas.js
import { RANCH_NAMES, state } from "./config.js?v=14";
import {
  buscarProductoPorCodigo,
  obtenerExistenciasRancho,
  obtenerHistorialKardex,
} from "./inventory.js?v=15";
import { mostrarToast } from "./ui.js?v=13";
import {
  appHooks,
  normalizarCodigoProtocolo,
  normalizarCodigoInternoEscaneado,
  getSupabaseClientProtocolos,
  imprimirEtiquetaCodigo,
} from "./helpers.js?v=1";
import {
  valeSalidaItems,
  CORRALES_PROTOCOLOS,
  CORRALES_VACUNAS,
  valeState,
  agregarItemAlCarritoInterno,
  renderCarritoValeSalida,
} from "./escaner-vale.js?v=1";

const TABLA_KARDEX = "movimientos_inventario";

let LISTA_PROTOCOLOS_CACHE = [];
let INSUMOS_PROTOCOLO_TEMP = [];
const CATALOGO_PROTOCOLO_MAP = new Map();

let LISTA_VACUNAS_CACHE = [];
let INSUMOS_VACUNA_TEMP = [];
let CONSUMIBLES_VACUNA_SELECCIONADOS = [];

function obtenerAreaProtocoloActiva() {
  return state.activeAreaFilter && state.activeAreaFilter !== "TODAS"
    ? state.activeAreaFilter
    : "FARMACIA";
}

// ============================================================================
// VISTAS DE HISTORIAL: PROTOCOLOS APLICADOS Y VACUNAS APLICADAS
// ============================================================================
export async function renderVistaProtocolosAplicados(container) {
  const ranchoNombre = RANCH_NAMES[state.activeRanchId] || state.activeRanchId;
  const area = obtenerAreaProtocoloActiva();
  const esAdmin =
    String(state.currentUser?.rol || "").trim().toUpperCase() === "ADMIN";

  container.innerHTML = `
    <div class="space-y-4">
      <div class="bg-white p-5 rounded-2xl shadow-sm border border-slate-200 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div>
          <h2 class="font-bold text-lg text-slate-800">📋 Protocolos Aplicados (Salidas) — ${ranchoNombre}</h2>
          <p class="text-xs text-slate-500">Historial agrupado por vale de los protocolos registrados aplicados, con corral, vaca y médico.</p>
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
    const movs = await obtenerHistorialKardex(state.activeRanchId, 1500, area);

    // SOLO vales que realmente salieron como Protocolo registrado
    const movsProtocolos = (movs || []).filter((m) => {
      if (m.tipo_movimiento !== "SALIDA" && m.tipo_movimiento !== "MERMA") {
        return false;
      }
      const dest = String(m.motivo_destino || "");
      return dest.includes("Protocolos:");
    });

    const gruposMap = new Map();

    for (const m of movsProtocolos) {
      const rawMotivo = String(m.motivo_destino || "");
      const matchFolio = rawMotivo.match(/^\[(VALE-[^\]]+)\]\s*(.*)$/);
      const folio = matchFolio ? matchFolio[1] : `MOV-${m.id_movimiento}`;
      const resto = matchFolio ? matchFolio[2] : rawMotivo;

      const [corralPart, detallePart = ""] = resto.split(" - ");
      const corral = (corralPart || "HOSPITAL").trim().toUpperCase();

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
          tienePrefijoVale: Boolean(matchFolio),
          idsMovimientos: [],
          fecha: m.fecha_movimiento,
          corral,
          vacas,
          medico,
          protocolos: protocolosTxt || "Salida de Protocolo",
          usuario: m.id_usuario,
          insumos: [],
        });
      }

      const grupo = gruposMap.get(folio);
      if (m.id_movimiento) grupo.idsMovimientos.push(m.id_movimiento);

      const prod = m.productos_almacen || {};
      const lote = m.inventario_lotes || {};
      grupo.insumos.push({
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

          const panelEdicionAdmin = esAdmin
            ? `
              <div id="edit-box-${g.folio}" class="hidden bg-amber-50/70 border border-amber-200 rounded-xl p-3.5 space-y-3">
                <div class="text-xs font-bold text-amber-950">🛠️ Corrección de Admin (${g.folio})</div>
                <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2 text-xs">
                  <div>
                    <label class="block text-[10px] font-bold text-slate-500 uppercase mb-1">Tipo</label>
                    <select data-adm-tipo="${g.folio}" class="w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5 font-semibold">
                      <option value="PROTOCOLO" selected>💉 Protocolo</option>
                      <option value="VACUNACION">🐄 Pasar a Vacunas</option>
                      <option value="NORMAL">📦 Salida Normal (Quitar de aquí)</option>
                    </select>
                  </div>
                  <div>
                    <label class="block text-[10px] font-bold text-slate-500 uppercase mb-1">Corral / Destino</label>
                    <input type="text" data-adm-corral="${g.folio}" value="${g.corral}"
                      class="w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5 font-semibold uppercase" />
                  </div>
                  <div>
                    <label class="block text-[10px] font-bold text-slate-500 uppercase mb-1">Protocolo / Detalle</label>
                    <input type="text" data-adm-prot="${g.folio}" value="${g.protocolos}"
                      class="w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5" />
                  </div>
                  <div>
                    <label class="block text-[10px] font-bold text-slate-500 uppercase mb-1">Vaca(s)</label>
                    <input type="text" data-adm-vacas="${g.folio}" value="${g.vacas}"
                      class="w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5" />
                  </div>
                  <div>
                    <label class="block text-[10px] font-bold text-slate-500 uppercase mb-1">Médico</label>
                    <input type="text" data-adm-medico="${g.folio}" value="${g.medico}"
                      class="w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5 uppercase" />
                  </div>
                </div>
                <div class="flex justify-end gap-2">
                  <button type="button" data-adm-cancel="${g.folio}"
                    class="btn-adm-cancel text-xs px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-slate-700 font-semibold cursor-pointer">
                    Cancelar
                  </button>
                  <button type="button" data-adm-save="${g.folio}"
                    class="btn-adm-save text-xs px-3.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-bold cursor-pointer">
                    💾 Guardar Corrección
                  </button>
                </div>
              </div>`
            : "";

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
                <div class="flex items-center gap-2 text-xs text-slate-500">
                  <span class="font-mono font-semibold text-slate-700">${g.folio}</span> • ${fechaFmt}
                  ${
                    esAdmin
                      ? `<button type="button" data-adm-toggle="${g.folio}"
                          class="btn-adm-toggle ml-1 px-2.5 py-1 rounded-lg bg-amber-100 hover:bg-amber-200 text-amber-950 font-bold text-[11px] cursor-pointer">
                          ✏️ Corregir
                        </button>`
                      : ""
                  }
                </div>
              </div>

              ${panelEdicionAdmin}

              <div class="bg-slate-50 rounded-xl px-3.5 py-1.5 border border-slate-100">
                ${filasInsumos}
              </div>
            </div>`;
        })
        .join("");

      if (esAdmin) {
        contenedor.querySelectorAll(".btn-adm-toggle").forEach((btn) => {
          btn.addEventListener("click", () => {
            const box = document.getElementById(
              `edit-box-${btn.dataset.admToggle}`,
            );
            box?.classList.toggle("hidden");
          });
        });

        contenedor.querySelectorAll(".btn-adm-cancel").forEach((btn) => {
          btn.addEventListener("click", () => {
            document
              .getElementById(`edit-box-${btn.dataset.admCancel}`)
              ?.classList.add("hidden");
          });
        });

        contenedor.querySelectorAll(".btn-adm-save").forEach((btn) => {
          btn.addEventListener("click", async () => {
            const folio = btn.dataset.admSave;
            const grupo = listaVales.find((x) => x.folio === folio);
            const db = getSupabaseClientProtocolos();
            if (!grupo || !db || !grupo.idsMovimientos.length) return;

            const tipo =
              contenedor.querySelector(`[data-adm-tipo="${folio}"]`)?.value ||
              "PROTOCOLO";
            const corral = (
              contenedor.querySelector(`[data-adm-corral="${folio}"]`)?.value ||
              "HOSPITAL"
            )
              .trim()
              .toUpperCase();
            const prot = (
              contenedor.querySelector(`[data-adm-prot="${folio}"]`)?.value ||
              ""
            ).trim();
            const vacas = (
              contenedor.querySelector(`[data-adm-vacas="${folio}"]`)?.value ||
              ""
            ).trim();
            const medico = (
              contenedor.querySelector(`[data-adm-medico="${folio}"]`)?.value ||
              ""
            )
              .trim()
              .toUpperCase();

            const partes = [
              vacas ? `Vacas: ${vacas}` : "",
              medico ? `Médico: ${medico}` : "",
              tipo === "PROTOCOLO"
                ? `Protocolos: ${prot || "Protocolo"}`
                : tipo === "VACUNACION"
                  ? `Vacunación: ${prot || "Jornada de Vacunación"}`
                  : prot,
            ].filter(Boolean);

            const prefijo = grupo.tienePrefijoVale ? `[${folio}] ` : "";
            const nuevoMotivo = partes.length
              ? `${prefijo}${corral} - ${partes.join(" | ")}`
              : `${prefijo}${corral}`;

            btn.disabled = true;
            btn.textContent = "Guardando...";

            const { error } = await db
              .from(TABLA_KARDEX)
              .update({ motivo_destino: nuevoMotivo })
              .in("id_movimiento", grupo.idsMovimientos);

            if (error) {
              mostrarToast("Error al corregir: " + error.message, "error");
              btn.disabled = false;
              btn.textContent = "💾 Guardar Corrección";
              return;
            }

            mostrarToast(`✅ Vale ${folio} corregido correctamente.`, "success");
            renderVistaProtocolosAplicados(container);
          });
        });
      }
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

export async function renderVistaVacunasAplicadas(container) {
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
    const movs = await obtenerHistorialKardex(state.activeRanchId, 1500, area);

    const movsVacunas = (movs || []).filter((m) => {
      if (m.tipo_movimiento !== "SALIDA" && m.tipo_movimiento !== "MERMA") {
        return false;
      }
      const dest = String(m.motivo_destino || "").toUpperCase();
      return (
        dest.includes("VACUNACIÓN:") ||
        dest.includes("VACUNACION:") ||
        dest.includes("VACUNA")
      );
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
        } else if (
          seg.startsWith("Vacunación:") ||
          seg.startsWith("Vacunacion:")
        ) {
          kitTxt = seg.replace(/Vacunaci[oó]n:/i, "").trim();
        } else if (!kitTxt && seg.toUpperCase().includes("VACUNA")) {
          kitTxt = seg;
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
// MÓDULO DE PROTOCOLOS DE FARMACIA
// ============================================================================
function sincronizarDestinoProtocoloEnVale(nuevoDestino) {
  valeState.destinoProtocoloSeleccionado = CORRALES_PROTOCOLOS.includes(
    nuevoDestino,
  )
    ? nuevoDestino
    : "HOSPITAL";
  const selectVale = document.getElementById("vale-destino-area");
  if (selectVale && valeState.protocolosCargadosEnVale.length > 0) {
    selectVale.value = valeState.destinoProtocoloSeleccionado;
  }
  actualizarBarraResumenModalProtocolos();
}

function sincronizarVacasProtocoloEnVale(valor) {
  valeState.vacasProtocoloSeleccionadas = String(valor || "");
  const inpVale = document.getElementById("vale-vacas");
  if (inpVale) {
    inpVale.value = valeState.vacasProtocoloSeleccionadas;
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
  const resumenProts = valeState.protocolosCargadosEnVale.length
    ? ` (${valeState.protocolosCargadosEnVale.join(" + ")})`
    : "";
  const resumenVacas = valeState.vacasProtocoloSeleccionadas.trim()
    ? ` • Vacas: ${valeState.vacasProtocoloSeleccionadas.trim()}`
    : "";
  texto.textContent = `🛒 Corral: ${valeState.destinoProtocoloSeleccionado}${resumenVacas} • ${valeSalidaItems.length} producto(s)${resumenProts}`;
}

async function abrirModalProtocolos() {
  const modal = document.getElementById("modal-protocolos");
  if (!modal) return;
  modal.classList.remove("hidden");

  const selectCorral = document.getElementById("protocolo-destino-corral");
  if (selectCorral) {
    selectCorral.value = valeState.destinoProtocoloSeleccionado;
  }

  const inpVacasModal = document.getElementById("protocolo-vacas-input");
  if (inpVacasModal) {
    inpVacasModal.value = valeState.vacasProtocoloSeleccionadas;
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
    valeState.destinoProtocoloSeleccionado = selectCorral.value;
  }

  const inpVacasModal = document.getElementById("protocolo-vacas-input");
  if (inpVacasModal) {
    valeState.vacasProtocoloSeleccionadas = inpVacasModal.value;
  }

  if (state.activeView !== "escaner") {
    await appHooks.cambiarVista("escaner");
  }

  await agregarProtocoloAlVale(prot, dosis);
  if (inputDosis) inputDosis.value = "1";
  actualizarBarraResumenModalProtocolos();
}

export async function buscarYAgregarProtocoloPorCodigo(
  codigoEscaneado,
  dosis = 1,
) {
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

  if (
    valeSalidaItems.length > 0 &&
    valeState.protocolosCargadosEnVale.length === 0
  ) {
    mostrarToast(
      "⚠️ Vacía el vale actual antes de cargar un protocolo cerrado.",
      "warning",
    );
    return;
  }

  const detalles = protocolo.protocolos_farmacia_detalle || [];
  if (detalles.length === 0) {
    mostrarToast("Este protocolo no tiene insumos configurados.", "warning");
    return;
  }

  const planLotes = [];
  const faltantes = [];

  // 1. VALIDACIÓN PREVIA: revisar TODOS los insumos antes de agregar nada al vale
  for (const item of detalles) {
    const cantidadRequerida = Number(
      (parseFloat(item.cantidad_por_dosis) * dosis).toFixed(3),
    );

    const producto = await buscarProductoPorCodigo(
      item.codigo_barras,
      state.activeRanchId,
      obtenerAreaProtocoloActiva(),
    );

    const nombreRef = obtenerNombreProductoProtocolo(item.codigo_barras);

    if (!producto || !producto.lotes || producto.lotes.length === 0) {
      faltantes.push({
        codigo: item.codigo_barras,
        nombre: producto?.nombre || nombreRef,
        requerido: cantidadRequerida,
        disponible: 0,
        unidad: producto?.unidad_medida || "",
      });
      continue;
    }

    let restante = cantidadRequerida;
    let disponibleRealTotal = 0;

    for (const lote of producto.lotes) {
      const yaEnVale = valeSalidaItems
        .filter(
          (it) =>
            it.codigo_barras === producto.codigo_barras &&
            Number(it.id_lote_interno) === Number(lote.id_lote_interno),
        )
        .reduce((acc, it) => acc + Number(it.cantidad || 0), 0);

      const disponibleLote = Number(
        Math.max(0, parseFloat(lote.existencia_actual || 0) - yaEnVale).toFixed(3),
      );
      if (disponibleLote <= 0) continue;

      disponibleRealTotal = Number(
        (disponibleRealTotal + disponibleLote).toFixed(3),
      );

      if (restante > 0) {
        const tomar = Math.min(disponibleLote, restante);
        planLotes.push({ producto, lote, tomar });
        restante = Number((restante - tomar).toFixed(3));
      }
    }

    if (restante > 0) {
      faltantes.push({
        codigo: producto.codigo_barras,
        nombre: producto.nombre,
        requerido: cantidadRequerida,
        disponible: disponibleRealTotal,
        unidad: producto.unidad_medida || "",
      });
    }
  }

  // 2. BLOQUEO: si falta cualquier producto o está en 0, NO se agrega nada al vale
  if (faltantes.length > 0) {
    const detalleTexto = faltantes
      .map(
        (f) =>
          `• ${f.nombre} (${f.codigo}): requiere ${f.requerido} ${f.unidad}, disponible ${f.disponible} ${f.unidad}`,
      )
      .join("\n");

    mostrarToast(
      `⛔ No se cargó "${protocolo.nombre_protocolo}": faltan ${faltantes.length} producto(s) en stock.`,
      "error",
    );

    alert(
      `⛔ Protocolo bloqueado: "${protocolo.nombre_protocolo}" (x${dosis})\n\n` +
        `No hay stock suficiente para completar este protocolo en ${RANCH_NAMES[state.activeRanchId] || state.activeRanchId}:\n\n` +
        `${detalleTexto}\n\n` +
        `Da entrada a los faltantes antes de volver a intentarlo.`,
    );
    return;
  }

  // 3. TODO COMPLETO: agregar todos los lotes al vale
  for (const paso of planLotes) {
    agregarItemAlCarritoInterno(
      paso.producto,
      paso.lote,
      paso.tomar,
      "PROTOCOLO",
    );
  }

  const claveCorta = (
    protocolo.codigo_protocolo || protocolo.nombre_protocolo
  ).replace(/^PROT-/i, "");
  valeState.protocolosCargadosEnVale.push(`${claveCorta} x${dosis}`);
  renderCarritoValeSalida();

  mostrarToast(
    `💉 Protocolo "${protocolo.nombre_protocolo}" (x${dosis}) agregado completo → ${valeState.destinoProtocoloSeleccionado}.`,
    "success",
  );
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
// MÓDULO DE KITS DE VACUNACIÓN Y SECADO
// ============================================================================
function sincronizarDestinoVacunaEnVale(nuevoDestino) {
  valeState.destinoVacunaSeleccionado = CORRALES_VACUNAS.includes(nuevoDestino)
    ? nuevoDestino
    : "SECADO";
  const selectVale = document.getElementById("vale-destino-area");
  if (selectVale && valeState.vacunasCargadasEnVale.length > 0) {
    selectVale.value = valeState.destinoVacunaSeleccionado;
  }
  actualizarBarraResumenVacunasModal();
}

function sincronizarMedicoVacunaEnVale(valor) {
  valeState.ultimoMedicoCapturado = String(valor || "").toUpperCase();
  const inpVale = document.getElementById("vale-medico");
  if (inpVale) {
    inpVale.value = valeState.ultimoMedicoCapturado;
  }
}

function actualizarCalculoVacunasEnVivo(val) {
  const num = parseInt(val, 10);
  valeState.cantidadVacasJornada = !isNaN(num) && num > 0 ? num : 1;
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
  const resumenVacs = valeState.vacunasCargadasEnVale.length
    ? ` (${valeState.vacunasCargadasEnVale.join(" + ")})`
    : "";
  texto.textContent = `🛒 Corral: ${valeState.destinoVacunaSeleccionado} • ${valeSalidaItems.length} producto(s) en vale${resumenVacs}`;
}

export async function abrirModalVacunas(codigoPreseleccionado = null) {
  const modal = document.getElementById("modal-vacunas");
  if (!modal) return;
  modal.classList.remove("hidden");

  const selectCorral = document.getElementById("vacuna-destino-corral");
  if (selectCorral) {
    selectCorral.value = valeState.destinoVacunaSeleccionado;
  }

  const inpVacas = document.getElementById("vacuna-cantidad-vacas");
  if (inpVacas) {
    inpVacas.value = valeState.cantidadVacasJornada;
  }

  const inpMed = document.getElementById("vacuna-medico-input");
  if (inpMed) {
    inpMed.value = valeState.ultimoMedicoCapturado;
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

  const nVacas = Math.max(1, Number(valeState.cantidadVacasJornada || 1));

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
  valeState.cantidadVacasJornada = nVacas;

  const selectCorral = document.getElementById("vacuna-destino-corral");
  if (selectCorral) {
    valeState.destinoVacunaSeleccionado = selectCorral.value;
  }

  const inpMed = document.getElementById("vacuna-medico-input");
  if (inpMed && inpMed.value.trim()) {
    valeState.ultimoMedicoCapturado = inpMed.value.trim().toUpperCase();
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
    await appHooks.cambiarVista("escaner");
  }

  const itemsAProcesar = [
    ...detalles.map((d) => ({
      codigo_barras: normalizarCodigoInternoEscaneado(d.codigo_barras),
      nombreSugerido: obtenerNombreProductoProtocolo(d.codigo_barras),
      cantidad: Number((Number(d.dosis_por_vaca || 1) * nVacas).toFixed(3)),
    })),
    ...CONSUMIBLES_VACUNA_SELECCIONADOS.map((c) => ({
      codigo_barras: normalizarCodigoInternoEscaneado(c.codigo_barras),
      nombreSugerido: c.nombre || c.codigo_barras,
      cantidad: Number(c.cantidad),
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
    valeState.vacunasCargadasEnVale.push(`${claveCorta} (${nVacas} vacas)`);
    valeState.vacasProtocoloSeleccionadas = `${nVacas} vacas`;
    CONSUMIBLES_VACUNA_SELECCIONADOS = [];
    renderizarConsumiblesVacunaSeleccionados();
    renderCarritoValeSalida();
    actualizarBarraResumenVacunasModal();

    mostrarToast(
      `🐄 Kit "${kit.nombre_kit}" para ${nVacas} vacas agregado → ${valeState.destinoVacunaSeleccionado}.`,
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

// Exponer funciones al ámbito global para los onclick de index.html y escaner-vale.js
export function registrarFuncionesGlobalesProtocolosYVacunas() {
  Object.assign(window, {
    buscarYAgregarProtocoloPorCodigo,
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
}
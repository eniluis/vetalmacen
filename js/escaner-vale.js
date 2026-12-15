// js/escaner-vale.js
import {
  RANCH_NAMES,
  AREA_NAMES,
  COMPRAS_WHATSAPP,
  CATEGORIAS_ALMACEN,
  AREAS_DESTINO_SALIDA,
  UNIDADES_MEDIDA,
  state,
} from "./config.js?v=14";
import {
  generarCodigoInterno,
  buscarProductoPorCodigo,
  buscarProductosPorNombre,
  registrarEntradaCompleta,
  registrarValeSalidaMultiple,
  registrarTraspasoEntreRanchos,
} from "./inventory.js?v=15";
import { mostrarToast } from "./ui.js?v=13";
import {
  appHooks,
  normalizarCodigoProtocolo,
  normalizarCodigoVacuna,
  normalizarCodigoInternoEscaneado,
  imprimirEtiquetaCodigo,
  generarUrlWhatsappReorden,
  descargarExcelEstilizado,
} from "./helpers.js?v=1";

export const valeSalidaItems = [];
export const CORRALES_PROTOCOLOS = ["HOSPITAL", "PARIDAS", "FRESCAS", "CRIANZA"];
export const CORRALES_VACUNAS = [
  "SECADO",
  "CRIANZA",
  "PARIDAS",
  "FRESCAS",
  "HOSPITAL",
];

// Estado compartido con protocolos y vacunas
export const valeState = {
  modoPistoleoDirecto: false,
  destinoProtocoloSeleccionado: "HOSPITAL",
  protocolosCargadosEnVale: [],
  vacasProtocoloSeleccionadas: "",
  ultimoMedicoCapturado: "",
  destinoVacunaSeleccionado: "SECADO",
  cantidadVacasJornada: 1,
  vacunasCargadasEnVale: [],
};

window.__pistoleoDirectoActivo = false;

export function agregarItemAlCarritoInterno(
  producto,
  loteObj,
  cantidadVal,
  origen = "MANUAL",
) {
  if (valeState.protocolosCargadosEnVale.length > 0 && origen !== "PROTOCOLO") {
    mostrarToast(
      "🔒 Vale bloqueado por Protocolo: no se pueden agregar productos extra. Vacía el vale para hacer una salida normal.",
      "warning",
    );
    return false;
  }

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

export function renderCarritoValeSalida() {
  const box = document.getElementById("vale-carrito-container");
  if (!box) return;

  if (!valeSalidaItems.length) {
    valeState.protocolosCargadosEnVale = [];
    valeState.vacunasCargadasEnVale = [];
    valeState.vacasProtocoloSeleccionadas = "";
    const inpModalVacas = document.getElementById("protocolo-vacas-input");
    if (inpModalVacas) inpModalVacas.value = "";

    box.innerHTML = `
      <div class="bg-white p-5 rounded-2xl border border-dashed border-slate-300 text-center text-sm text-slate-400">
        🛒 <b>Vale de salida vacío:</b> Escanea un producto, protocolo (<code>PROT-XXX</code>) o kit de vacunas (<code>VAC-XXX</code>), o usa los botones <b>💉 Protocolos</b> / <b>🐄 Vacunación</b>.
      </div>`;
    return;
  }

  const esValeDeVacunas = valeState.vacunasCargadasEnVale.length > 0;
  const esValeDeProtocolos =
    !esValeDeVacunas && valeState.protocolosCargadosEnVale.length > 0;

  const listaDestinos = esValeDeVacunas
    ? CORRALES_VACUNAS
    : esValeDeProtocolos
      ? CORRALES_PROTOCOLOS
      : AREAS_DESTINO_SALIDA;

  const destinoActivo = esValeDeVacunas
    ? valeState.destinoVacunaSeleccionado
    : valeState.destinoProtocoloSeleccionado;

  const opcionesDestino = listaDestinos
    .map(
      (a) =>
        `<option value="${a}" ${(esValeDeVacunas || esValeDeProtocolos) && a === destinoActivo ? "selected" : ""}>${a}</option>`,
    )
    .join("");

  const badgeProtocolos = esValeDeVacunas
    ? `<span class="text-xs bg-teal-100 text-teal-950 px-2.5 py-0.5 rounded-full font-bold ml-2">🐄 ${valeState.vacunasCargadasEnVale.join(" + ")}</span>`
    : esValeDeProtocolos
      ? `<span class="text-xs bg-indigo-100 text-indigo-900 px-2.5 py-0.5 rounded-full font-bold ml-2">💉 ${valeState.protocolosCargadosEnVale.join(" + ")}</span>`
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
            ${esValeDeProtocolos ? "disabled readonly" : ""}
            class="inp-vale-cant w-24 text-right font-bold text-sm border border-slate-300 rounded-xl px-2.5 py-1.5 disabled:bg-slate-100 disabled:text-slate-600 disabled:cursor-not-allowed" />
          <span class="text-xs text-slate-500 w-16 truncate">${item.unidad_medida}</span>
          ${
            esValeDeProtocolos
              ? `<span title="Protocolo cerrado (insumos exactos)" class="text-indigo-500 px-2.5 py-1.5 text-sm select-none">🔒</span>`
              : `<button type="button" data-vale-del="${idx}"
                  class="btn-vale-del text-red-600 hover:bg-red-50 rounded-xl px-2.5 py-1.5 font-bold text-sm">✕</button>`
          }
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
          <span>Vacunación: ${valeState.vacunasCargadasEnVale.join(", ")}</span>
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
            value="${valeState.vacasProtocoloSeleccionadas || `${valeState.cantidadVacasJornada} vacas`}"
            class="w-full rounded-xl border border-teal-300 bg-white px-3 py-2.5 text-sm font-bold text-slate-900 focus:border-teal-600 focus:outline-none" />
        </div>
        <div>
          <label class="block text-xs font-bold text-slate-700 mb-1">
            🩺 Nombre del Médico *
          </label>
          <input id="vale-medico" type="text" required
            placeholder="Ej. MED ROBERTO"
            value="${valeState.ultimoMedicoCapturado}"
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
          <span>Protocolos: ${valeState.protocolosCargadosEnVale.join(", ")}</span>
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
            value="${valeState.vacasProtocoloSeleccionadas}"
            class="w-full rounded-xl border border-indigo-300 bg-white px-3 py-2.5 text-sm font-bold text-slate-900 focus:border-indigo-600 focus:outline-none" />
        </div>
        <div>
          <label class="block text-xs font-bold text-slate-700 mb-1">
            🩺 Nombre del Médico *
          </label>
          <input id="vale-medico" type="text" required
            placeholder="Ej. MED ROBERTO"
            value="${valeState.ultimoMedicoCapturado}"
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
            value="${valeState.vacasProtocoloSeleccionadas}"
            class="w-full rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-sm" />
        </div>
        <div>
          <label class="block text-xs font-semibold text-slate-600 mb-1">
            🩺 Médico / Responsable (Opcional)
          </label>
          <input id="vale-medico" type="text"
            placeholder="Ej. MED ROBERTO"
            value="${valeState.ultimoMedicoCapturado}"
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
        valeState.destinoVacunaSeleccionado = e.target.value;
      });
    }
  } else if (esValeDeProtocolos) {
    const selDest = document.getElementById("vale-destino-area");
    if (selDest) {
      selDest.addEventListener("change", (e) => {
        valeState.destinoProtocoloSeleccionado = e.target.value;
      });
    }
  }

  const inpVacasVale = document.getElementById("vale-vacas");
  if (inpVacasVale) {
    inpVacasVale.addEventListener("input", (e) => {
      valeState.vacasProtocoloSeleccionadas = e.target.value;
      const inpModal = document.getElementById("protocolo-vacas-input");
      if (inpModal) inpModal.value = valeState.vacasProtocoloSeleccionadas;
    });
  }

  const inpMedicoVale = document.getElementById("vale-medico");
  if (inpMedicoVale) {
    inpMedicoVale.addEventListener("input", (e) => {
      valeState.ultimoMedicoCapturado = e.target.value.toUpperCase();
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
        valeState.protocolosCargadosEnVale = [];
        valeState.vacunasCargadasEnVale = [];
        valeState.vacasProtocoloSeleccionadas = "";
      }
      renderCarritoValeSalida();
    });
  });

  document.getElementById("btn-vaciar-vale").addEventListener("click", () => {
    valeSalidaItems.length = 0;
    valeState.protocolosCargadosEnVale = [];
    valeState.vacunasCargadasEnVale = [];
    valeState.vacasProtocoloSeleccionadas = "";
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
        valeState.ultimoMedicoCapturado = medicoTxt;
      }

      const partesDetalle = [
        vacasTxt ? `Vacas: ${vacasTxt}` : "",
        medicoTxt ? `Médico: ${medicoTxt}` : "",
        esValeDeVacunas
          ? `Vacunación: ${valeState.vacunasCargadasEnVale.join(", ")}`
          : esValeDeProtocolos
            ? `Protocolos: ${valeState.protocolosCargadosEnVale.join(", ")}`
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
        valeState.protocolosCargadosEnVale = [];
        valeState.vacunasCargadasEnVale = [];
        valeState.vacasProtocoloSeleccionadas = "";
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
          await appHooks.actualizarContadorAlertas();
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

export function renderVistaEscaner(container) {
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

            <label for="chk-pistoleo-directo" class="mb-3 flex items-center justify-between gap-2 px-3 py-2 rounded-xl border cursor-pointer transition ${valeState.modoPistoleoDirecto ? "bg-amber-50 border-amber-400 text-amber-950" : "bg-slate-50 border-slate-200 text-slate-700"}">
              <div class="flex items-center gap-2">
                <input id="chk-pistoleo-directo" type="checkbox" ${valeState.modoPistoleoDirecto ? "checked" : ""}
                  class="w-4 h-4 accent-emerald-600 rounded cursor-pointer" />
                <div>
                  <span class="text-xs font-bold block leading-tight">⚡ Pistoleo directo (+1 al vale)</span>
                  <span class="text-[10px] text-slate-500">Cada escaneo agrega 1 pza sin dar clic en Agregar</span>
                </div>
              </div>
              <span id="badge-pistoleo-estado" class="text-[10px] font-extrabold px-2 py-0.5 rounded-full ${valeState.modoPistoleoDirecto ? "bg-amber-400 text-slate-950" : "bg-slate-200 text-slate-600"}">
                ${valeState.modoPistoleoDirecto ? "ACTIVO" : "OFF"}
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
      valeState.modoPistoleoDirecto = e.target.checked;
      window.__pistoleoDirectoActivo = valeState.modoPistoleoDirecto;
      const badge = document.getElementById("badge-pistoleo-estado");
      const label = chkPistoleo.closest("label");
      if (valeState.modoPistoleoDirecto) {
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
    const scanner = appHooks.scanner;
    if (scanner && scanner.isCameraRunning) {
      await scanner.stopCamera();
      btnCam.textContent = "Cámara";
      btnCam.classList.replace("bg-red-600", "bg-emerald-600");
    } else if (scanner) {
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
        const cargado =
          typeof window.buscarYAgregarProtocoloPorCodigo === "function"
            ? await window.buscarYAgregarProtocoloPorCodigo(valNormalizado, 1)
            : false;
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
        if (typeof window.abrirModalVacunas === "function") {
          await window.abrirModalVacunas(valVacunaNorm);
        }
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

export async function procesarCodigoEscaneado(codigo, source = "MANUAL") {
  if (
    window.__conteoRapidoActivo &&
    typeof window.__registrarEscaneoConteo === "function"
  ) {
    await window.__registrarEscaneoConteo(codigo);
    return;
  }

  if (
    state.currentUser &&
    String(state.currentUser.rol || "").trim().toUpperCase() === "ENTRADAS" &&
    state.activeView === "entradas-lector" &&
    typeof appHooks.evaluarCodigoParaEntrada === "function"
  ) {
    await appHooks.evaluarCodigoParaEntrada(codigo, source);
    return;
  }

  const codigoLimpio = normalizarCodigoProtocolo(codigo);
  if (codigoLimpio.startsWith("PROT-")) {
    if (state.activeView !== "escaner") {
      await appHooks.cambiarVista("escaner");
    }
    const cargado =
      typeof window.buscarYAgregarProtocoloPorCodigo === "function"
        ? await window.buscarYAgregarProtocoloPorCodigo(codigoLimpio, 1)
        : false;
    const panel = document.getElementById("scan-result-panel");
    if (cargado) {
      if (panel) {
        panel.innerHTML = `
          <div class="bg-indigo-50 border border-indigo-200 p-6 rounded-2xl text-center space-y-1">
            <div class="text-sm font-bold text-indigo-900">💉 Protocolo cargado al vale: ${codigoLimpio}</div>
            <div class="text-xs text-indigo-700">Corral: <b>${valeState.destinoProtocoloSeleccionado}</b> • Ingresa el arete de la(s) vaca(s) y el médico abajo.</div>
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
      await appHooks.cambiarVista("escaner");
    }
    if (typeof window.abrirModalVacunas === "function") {
      await window.abrirModalVacunas(codigoVacuna);
    }
    return;
  }

  if (state.activeView !== "escaner") {
    await appHooks.cambiarVista("escaner");
  }

  const codigoBusqueda = normalizarCodigoInternoEscaneado(codigo);

  const inputCantActual = document.getElementById("mov-cantidad");
  if (
    !valeState.modoPistoleoDirecto &&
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

  const scanner = appHooks.scanner;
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

    if (valeState.modoPistoleoDirecto && source !== "MANUAL") {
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
            await appHooks.actualizarContadorAlertas();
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

export function renderFormularioAltaOEntrada(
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
          await appHooks.actualizarContadorAlertas();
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
      await appHooks.actualizarContadorAlertas();
      appHooks.cambiarVista("existencias");
    });
  }
}
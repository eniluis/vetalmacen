// js/salidas-linyu.js
import { supabase, RANCH_NAMES, state } from "./config.js?v=14";

let salidasLinyuCache = [];
let salidasLinyuFiltradas = [];

function formatearFechaInput(fecha) {
  const anio = fecha.getFullYear();
  const mes = String(fecha.getMonth() + 1).padStart(2, "0");
  const dia = String(fecha.getDate()).padStart(2, "0");
  return `${anio}-${mes}-${dia}`;
}

function obtenerRangoMesActual() {
  const hoy = new Date();
  const primerDia = new Date(hoy.getFullYear(), hoy.getMonth(), 1);
  return {
    inicio: formatearFechaInput(primerDia),
    fin: formatearFechaInput(hoy),
  };
}

export function renderVistaSalidasLinyu(container) {
  const nombreRancho = RANCH_NAMES[state.activeRanchId] || state.activeRanchId;
  const { inicio, fin } = obtenerRangoMesActual();

  container.innerHTML = `
    <div class="bg-[#fffbeb] rounded-2xl border-2 border-amber-300 shadow-sm overflow-hidden">
      <!-- Encabezado -->
      <div class="px-5 pt-5 pb-3 border-b border-amber-200/80">
        <h2 class="text-lg sm:text-xl font-extrabold text-amber-950 flex items-center gap-2 tracking-tight">
          <span>📋</span> Salidas de Almacén — ${nombreRancho}
        </h2>
        <p id="linyu-resumen" class="text-xs sm:text-sm text-amber-900/75 mt-0.5 font-medium">
          Consulta de salidas registradas (Farmacia + Almacén + Mantenimiento + Limpieza)
        </p>
      </div>

      <!-- Barra de búsqueda, 2 fechas y botones -->
      <div class="px-5 py-3.5 bg-amber-50/70 border-b border-amber-200 flex flex-wrap items-center justify-between gap-2.5">
        <div class="flex flex-wrap items-center gap-2.5 flex-1 min-w-[260px]">
          <!-- Buscador -->
          <div class="relative w-full sm:w-64">
            <span class="absolute left-3 top-1/2 -translate-y-1/2 text-amber-600 text-xs pointer-events-none">🔍</span>
            <input
              type="text"
              id="linyu-buscar"
              placeholder="Buscar producto, folio VALE, usuario..."
              class="w-full pl-8 pr-3 py-2 text-xs sm:text-sm rounded-xl border border-amber-300 bg-white text-slate-800 placeholder:text-slate-400 outline-none focus:border-amber-500 focus:ring-2 focus:ring-amber-200"
            />
          </div>

          <!-- Rango de 2 fechas -->
          <div class="flex flex-wrap items-center gap-1.5 text-xs sm:text-sm text-amber-950">
            <label for="linyu-fecha-inicio" class="font-bold">Desde:</label>
            <input
              type="date"
              id="linyu-fecha-inicio"
              value="${inicio}"
              class="px-2.5 py-1.5 rounded-xl border border-amber-300 bg-white text-slate-800 outline-none focus:border-amber-500 focus:ring-2 focus:ring-amber-200 cursor-pointer"
            />
            <span class="text-amber-600 font-bold px-0.5">—</span>
            <label for="linyu-fecha-fin" class="font-bold">Hasta:</label>
            <input
              type="date"
              id="linyu-fecha-fin"
              value="${fin}"
              class="px-2.5 py-1.5 rounded-xl border border-amber-300 bg-white text-slate-800 outline-none focus:border-amber-500 focus:ring-2 focus:ring-amber-200 cursor-pointer"
            />
          </div>
        </div>

        <!-- Botones rápidos + Exportar Excel -->
        <div class="flex flex-wrap items-center gap-1.5">
          <div class="inline-flex rounded-xl border border-amber-300 bg-amber-100/70 p-0.5">
            <button
              type="button"
              id="linyu-btn-todos"
              class="px-3 py-1.5 text-xs font-extrabold rounded-lg text-amber-950 hover:bg-amber-300/70 transition cursor-pointer"
              title="Ver últimas 200 salidas sin filtro de fechas"
            >
              Todos
            </button>
            <button
              type="button"
              id="linyu-btn-hoy"
              class="px-3 py-1.5 text-xs font-bold rounded-lg text-amber-950 hover:bg-amber-300/70 transition cursor-pointer"
            >
              Hoy
            </button>
            <button
              type="button"
              id="linyu-btn-mes"
              class="px-3 py-1.5 text-xs font-bold rounded-lg bg-amber-400 text-amber-950 shadow-xs transition cursor-pointer"
            >
              Este Mes
            </button>
          </div>

          <button
            type="button"
            id="linyu-btn-excel"
            class="px-3.5 py-2 text-xs font-extrabold rounded-xl border border-amber-400 bg-white text-amber-950 hover:bg-amber-100 shadow-xs transition cursor-pointer flex items-center gap-1.5"
          >
            <span>Exportar Excel</span>
          </button>
        </div>
      </div>

      <!-- Tabla de salidas -->
      <div class="overflow-x-auto bg-white">
        <table class="w-full text-left border-collapse">
          <thead>
            <tr class="bg-amber-400/90 border-b border-amber-500/40 text-[11px] font-extrabold text-amber-950 uppercase tracking-wider">
              <th class="px-4 py-3 whitespace-nowrap">FECHA / HORA</th>
              <th class="px-4 py-3 whitespace-nowrap">TIPO</th>
              <th class="px-4 py-3 whitespace-nowrap">PRODUCTO / LOTE</th>
              <th class="px-4 py-3 whitespace-nowrap">CANTIDAD</th>
              <th class="px-4 py-3 whitespace-nowrap">VALOR EST.</th>
              <th class="px-4 py-3">DESTINO / MOTIVO</th>
              <th class="px-4 py-3 whitespace-nowrap">USUARIO</th>
            </tr>
          </thead>
          <tbody id="linyu-tabla-body" class="divide-y divide-amber-100 text-xs sm:text-sm text-slate-700">
            <tr>
              <td colspan="7" class="px-4 py-10 text-center text-amber-700/70">
                Cargando salidas...
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>
  `;

  const marcarBotonActivo = (idActivo) => {
    ["linyu-btn-todos", "linyu-btn-hoy", "linyu-btn-mes"].forEach((id) => {
      const btn = document.getElementById(id);
      if (!btn) return;
      const activo = id === idActivo;
      btn.classList.toggle("bg-amber-400", activo);
      btn.classList.toggle("shadow-xs", activo);
      btn.classList.toggle("font-extrabold", activo);
      btn.classList.toggle("font-bold", !activo);
    });
  };

  document
    .getElementById("linyu-buscar")
    ?.addEventListener("input", filtrarSalidasLinyu);

  document
    .getElementById("linyu-fecha-inicio")
    ?.addEventListener("change", () => {
      marcarBotonActivo("");
      cargarSalidasLinyu();
    });

  document
    .getElementById("linyu-fecha-fin")
    ?.addEventListener("change", () => {
      marcarBotonActivo("");
      cargarSalidasLinyu();
    });

  document
    .getElementById("linyu-btn-todos")
    ?.addEventListener("click", () => {
      document.getElementById("linyu-fecha-inicio").value = "";
      document.getElementById("linyu-fecha-fin").value = "";
      marcarBotonActivo("linyu-btn-todos");
      cargarSalidasLinyu();
    });

  document
    .getElementById("linyu-btn-hoy")
    ?.addEventListener("click", () => {
      const hoyStr = formatearFechaInput(new Date());
      document.getElementById("linyu-fecha-inicio").value = hoyStr;
      document.getElementById("linyu-fecha-fin").value = hoyStr;
      marcarBotonActivo("linyu-btn-hoy");
      cargarSalidasLinyu();
    });

  document
    .getElementById("linyu-btn-mes")
    ?.addEventListener("click", () => {
      const r = obtenerRangoMesActual();
      document.getElementById("linyu-fecha-inicio").value = r.inicio;
      document.getElementById("linyu-fecha-fin").value = r.fin;
      marcarBotonActivo("linyu-btn-mes");
      cargarSalidasLinyu();
    });

  document
    .getElementById("linyu-btn-excel")
    ?.addEventListener("click", exportarSalidasExcel);

  cargarSalidasLinyu();
}

async function cargarSalidasLinyu() {
  const tbody = document.getElementById("linyu-tabla-body");
  const fechaInicio = document.getElementById("linyu-fecha-inicio")?.value;
  const fechaFin = document.getElementById("linyu-fecha-fin")?.value;
  if (!tbody) return;

  tbody.innerHTML = `
    <tr>
      <td colspan="7" class="px-4 py-10 text-center text-amber-700/70">
        Cargando salidas...
      </td>
    </tr>
  `;

  try {
    let query = supabase
      .from("movimientos_inventario")
      .select(`
        id_movimiento,
        fecha_movimiento,
        tipo_movimiento,
        codigo_barras,
        cantidad,
        motivo_destino,
        id_usuario,
        area,
        id_lote_interno,
        productos_almacen ( nombre, unidad_medida, costo_unitario ),
        inventario_lotes ( numero_lote )
      `)
      .eq("id_rancho", state.activeRanchId)
      .eq("tipo_movimiento", "SALIDA")
      .order("fecha_movimiento", { ascending: false });

    if (fechaInicio) {
      const [y, m, d] = fechaInicio.split("-").map(Number);
      const inicioISO = new Date(y, m - 1, d, 0, 0, 0, 0).toISOString();
      query = query.gte("fecha_movimiento", inicioISO);
    }

    if (fechaFin) {
      const [y, m, d] = fechaFin.split("-").map(Number);
      const finISO = new Date(y, m - 1, d, 23, 59, 59, 999).toISOString();
      query = query.lte("fecha_movimiento", finISO);
    }

    query = query.limit(fechaInicio || fechaFin ? 1000 : 200);

    const { data, error } = await query;
    if (error) throw error;

    salidasLinyuCache = data || [];
    filtrarSalidasLinyu();
  } catch (err) {
    console.error("Error cargando salidas de Linyu:", err);
    tbody.innerHTML = `
      <tr>
        <td colspan="7" class="px-4 py-10 text-center text-rose-500 font-semibold">
          Error al cargar las salidas. Revisa la consola.
        </td>
      </tr>
    `;
  }
}

function filtrarSalidasLinyu() {
  const texto = (document.getElementById("linyu-buscar")?.value || "")
    .trim()
    .toLowerCase();
  const tbody = document.getElementById("linyu-tabla-body");
  if (!tbody) return;

  salidasLinyuFiltradas = salidasLinyuCache.filter((m) => {
    if (!texto) return true;
    const nombreProd = (m.productos_almacen?.nombre || "").toLowerCase();
    const motivo = (m.motivo_destino || "").toLowerCase();
    const codigo = (m.codigo_barras || "").toLowerCase();
    const usuario = (m.id_usuario || "").toLowerCase();
    return (
      nombreProd.includes(texto) ||
      motivo.includes(texto) ||
      codigo.includes(texto) ||
      usuario.includes(texto)
    );
  });

  if (salidasLinyuFiltradas.length === 0) {
    tbody.innerHTML = `
      <tr>
        <td colspan="7" class="px-4 py-10 text-center text-amber-800/60 font-medium">
          No hay salidas registradas para este filtro.
        </td>
      </tr>
    `;
    return;
  }

  tbody.innerHTML = salidasLinyuFiltradas
    .map((m) => {
      const fechaObj = new Date(m.fecha_movimiento);
      const fechaTxt = fechaObj.toLocaleString("es-MX", {
        day: "2-digit",
        month: "2-digit",
        year: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        hour12: true,
      });

      const nombre = m.productos_almacen?.nombre || m.codigo_barras;
      const unidad = m.productos_almacen?.unidad_medida || "";
      const lote = m.inventario_lotes?.numero_lote || "SIN LOTE";
      const area = m.area || "FARMACIA";
      const costo = Number(m.productos_almacen?.costo_unitario || 0);
      const valorEst =
        costo > 0 ? `$${(Number(m.cantidad) * costo).toFixed(2)}` : "—";

      return `
        <tr class="even:bg-amber-50/40 hover:bg-amber-100/60 transition">
          <td class="px-4 py-3 whitespace-nowrap text-slate-600 text-xs">${fechaTxt}</td>
          <td class="px-4 py-3 whitespace-nowrap">
            <span class="inline-flex items-center px-2.5 py-0.5 rounded-full text-[10px] font-extrabold bg-amber-300 text-amber-950">
              SALIDA
            </span>
          </td>
          <td class="px-4 py-3">
            <div class="font-bold text-slate-900 leading-snug">${nombre}</div>
            <div class="text-[11px] text-slate-500">Lote: ${lote} • ${area}</div>
          </td>
          <td class="px-4 py-3 whitespace-nowrap font-bold text-slate-900">
            ${m.cantidad} ${unidad}
          </td>
          <td class="px-4 py-3 whitespace-nowrap text-slate-700">${valorEst}</td>
          <td class="px-4 py-3 text-slate-700 text-xs">${m.motivo_destino || "—"}</td>
          <td class="px-4 py-3 whitespace-nowrap font-mono text-[11px] text-slate-500">
            ${m.id_usuario || "—"}
          </td>
        </tr>
      `;
    })
    .join("");
}

function exportarSalidasExcel() {
  if (!salidasLinyuFiltradas.length) return;

  const encabezados = [
    "Fecha / Hora",
    "Tipo",
    "Producto",
    "Lote",
    "Area",
    "Cantidad",
    "Unidad",
    "Valor Est.",
    "Destino / Motivo",
    "Usuario",
  ];

  const escapar = (val) => `"${String(val ?? "").replace(/"/g, '""')}"`;

  const filas = salidasLinyuFiltradas.map((m) => {
    const fechaTxt = new Date(m.fecha_movimiento).toLocaleString("es-MX");
    const nombre = m.productos_almacen?.nombre || m.codigo_barras;
    const lote = m.inventario_lotes?.numero_lote || "SIN LOTE";
    const area = m.area || "FARMACIA";
    const unidad = m.productos_almacen?.unidad_medida || "";
    const costo = Number(m.productos_almacen?.costo_unitario || 0);
    const valorEst = costo > 0 ? (Number(m.cantidad) * costo).toFixed(2) : "";

    return [
      fechaTxt,
      "SALIDA",
      nombre,
      lote,
      area,
      m.cantidad,
      unidad,
      valorEst,
      m.motivo_destino || "",
      m.id_usuario || "",
    ]
      .map(escapar)
      .join(",");
  });

  const csv = "\uFEFF" + [encabezados.map(escapar).join(","), ...filas].join("\n");
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `salidas_${state.activeRanchId}_${formatearFechaInput(new Date())}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}
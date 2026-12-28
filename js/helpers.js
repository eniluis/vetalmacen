// js/helpers.js
import { RANCH_NAMES, COMPRAS_WHATSAPP, state } from "./config.js?v=14";
import * as configModule from "./config.js?v=14";
import { mostrarToast } from "./ui.js?v=13";

// Puente de callbacks para evitar dependencias circulares entre módulos
export const appHooks = {
  scanner: null,
  cambiarVista: async () => {},
  actualizarContadorAlertas: async () => {},
  actualizarBadgesCabecera: () => {},
  procesarCodigoEscaneado: async () => {},
};

function obtenerCostoUnitarioReal(prod) {
  if (!prod) return 0;
  const costo = Number(prod.costo_unitario || 0);
  const factor = Number(prod.factor_conversion || 1);
  return factor > 0 ? costo / factor : costo;
}

export function normalizarCodigoProtocolo(raw) {
  return String(raw || "")
    .trim()
    .toUpperCase()
    .replace(/^PROT[\s'\/_?¿-]+/, "PROT-");
}

export function normalizarCodigoVacuna(raw) {
  return String(raw || "")
    .trim()
    .toUpperCase()
    .replace(/^VAC[\s'\/_?¿-]+/, "VAC-");
}

export function normalizarCodigoInternoEscaneado(raw) {
  const limpio = String(raw || "")
    .trim()
    .toUpperCase();
  if (/^INT[\s'\/_?¿-]+/.test(limpio)) {
    return limpio.replace(/['\/_?¿]+/g, "-").replace(/-+/g, "-");
  }
  return limpio;
}

export function getSupabaseClientProtocolos() {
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

export function imprimirEtiquetaCodigo(codigo, nombreProducto, subtexto = "") {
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

export function formatoMoneda(val) {
  return Number(val || 0).toLocaleString("es-MX", {
    style: "currency",
    currency: "MXN",
  });
}

export function generarUrlWhatsappReorden(
  producto,
  stockActual,
  ranchOverride = null,
) {
  const ranchId = ranchOverride || state.activeRanchId;
  const ranchoNombre = RANCH_NAMES[ranchId] || ranchId;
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

export function descargarExcelEstilizado({ nombreArchivo, hojas }) {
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

export function exportarExcelFaltantesCompras({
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

    const costoUnitReal = obtenerCostoUnitarioReal(p);
    const importe = Number((pedir * costoUnitReal).toFixed(2));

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
      costoUnitReal > 0 ? costoUnitReal : 0,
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
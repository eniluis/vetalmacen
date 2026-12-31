// js/inventory.js
import {
  supabase,
  OFFLINE_QUEUE_KEY,
  RANCH_NAMES,
  state,
} from "./config.js?v=14";

function aplicarFiltroArea(query, area = state.activeAreaFilter) {
  if (area && area !== "TODAS") {
    return query.eq("area", area);
  }
  return query;
}

async function fetchAllRows(buildQuery, pageSize = 1000) {
  let all = [];
  let from = 0;
  while (true) {
    const { data, error } = await buildQuery().range(from, from + pageSize - 1);
    if (error) throw error;
    if (!data || data.length === 0) break;
    all = all.concat(data);
    if (data.length < pageSize) break;
    from += pageSize;
  }
  return all;
}

export function cargarColaOffline() {
  try {
    const raw = localStorage.getItem(OFFLINE_QUEUE_KEY);
    state.offlineQueue = raw ? JSON.parse(raw) : [];
  } catch {
    state.offlineQueue = [];
  }
  return state.offlineQueue;
}

function guardarColaOffline() {
  localStorage.setItem(OFFLINE_QUEUE_KEY, JSON.stringify(state.offlineQueue));
}

function encolarOperacionOffline(tipoOperacion, payload) {
  cargarColaOffline();
  state.offlineQueue.push({
    id_local: crypto.randomUUID(),
    tipo_operacion: tipoOperacion,
    payload,
    creado_en: new Date().toISOString(),
  });
  guardarColaOffline();
}

export async function sincronizarColaOffline() {
  cargarColaOffline();
  if (!state.offlineQueue.length || !navigator.onLine || !supabase) return 0;

  const pendientes = [...state.offlineQueue];
  const fallidos = [];
  let procesados = 0;

  for (const item of pendientes) {
    try {
      if (item.tipo_operacion === "ENTRADA_RPC") {
        const { error } = await supabase.rpc(
          "registrar_entrada_escaneo",
          item.payload,
        );
        if (error) throw error;
      } else if (item.tipo_operacion === "SALIDA_INSERT") {
        const { error } = await supabase
          .from("movimientos_inventario")
          .insert(item.payload);
        if (error) throw error;
      }
      procesados++;
    } catch (err) {
      if (err && err.code === "23505") {
        procesados++;
      } else {
        fallidos.push(item);
      }
    }
  }

  state.offlineQueue = fallidos;
  guardarColaOffline();
  return procesados;
}

export function generarCodigoInterno() {
  const timestampPart = Date.now().toString().slice(-4);
  const randomPart = Math.floor(10 + Math.random() * 90);
  const prefijo =
    state.activeAreaFilter === "MANTENIMIENTO"
      ? "MNT"
      : state.activeAreaFilter === "ALMACEN"
        ? "ALM"
        : "VET";
  return `${prefijo}-${timestampPart}${randomPart}`;
}

export async function buscarProductoPorCodigo(
  codigoBarras,
  idRancho,
  area = state.activeAreaFilter,
) {
  let qProd = supabase
    .from("productos_almacen")
    .select("*")
    .eq("codigo_barras", codigoBarras);

  qProd = aplicarFiltroArea(qProd, area);

  const { data: producto, error: errProd } = await qProd.maybeSingle();

  if (errProd) throw errProd;
  if (!producto) return null;

  let qLotes = supabase
    .from("inventario_lotes")
    .select("*")
    .eq("codigo_barras", codigoBarras)
    .eq("id_rancho", idRancho)
    .gt("existencia_actual", 0)
    .order("fecha_caducidad", { ascending: true, nullsFirst: true });

  qLotes = aplicarFiltroArea(qLotes, area);

  const { data: lotes, error: errLotes } = await qLotes;

  if (errLotes) throw errLotes;

  const resultado = {
    ...producto,
    stock_minimo: Number(producto.stock_minimo || 0),
    stock_maximo: Number(producto.stock_maximo || 0),
    lotes: lotes || [],
    stock_total: (lotes || []).reduce(
      (acc, l) => acc + Number(l.existencia_actual),
      0,
    ),
  };

  state.selectedProduct = resultado;
  return resultado;
}

export async function buscarProductosPorNombre(
  termino,
  area = state.activeAreaFilter,
) {
  let q = supabase
    .from("productos_almacen")
    .select("*")
    .eq("activo", true)
    .or(
      `nombre.ilike.%${termino}%,principio_activo.ilike.%${termino}%,codigo_barras.ilike.%${termino}%`,
    )
    .limit(25);

  q = aplicarFiltroArea(q, area);

  const { data, error } = await q;

  if (error) throw error;
  return data || [];
}

export async function registrarEntradaCompleta(datos) {
  const stockMin =
    datos.stock_minimo !== undefined && datos.stock_minimo !== ""
      ? Number(datos.stock_minimo)
      : 2;
  const stockMax =
    datos.stock_maximo !== undefined && datos.stock_maximo !== ""
      ? Number(datos.stock_maximo)
      : 0;

  let numeroLoteFinal = datos.numero_lote;
  const areaEntrada = datos.area || state.activeAreaFilter || "FARMACIA";

  // Si NO trae fecha de caducidad y hay internet, reutilizar un lote existente sin caducidad
  // para que productos como SHAMPOO o Sulfato de Cobre queden en un solo renglón.
  if (!datos.fecha_caducidad && navigator.onLine && supabase) {
    let qSinCad = supabase
      .from("inventario_lotes")
      .select("numero_lote")
      .eq("codigo_barras", datos.codigo_barras)
      .eq("id_rancho", datos.id_rancho)
      .is("fecha_caducidad", null)
      .order("id_lote_interno", { ascending: true })
      .limit(1);

    if (areaEntrada && areaEntrada !== "TODAS") {
      qSinCad = qSinCad.eq("area", areaEntrada);
    }

    const { data: loteExistenteSinCad } = await qSinCad.maybeSingle();
    if (loteExistenteSinCad?.numero_lote) {
      numeroLoteFinal = loteExistenteSinCad.numero_lote;
    }
  }

  const rpcPayload = {
    p_uuid_movimiento: crypto.randomUUID(),
    p_codigo_barras: datos.codigo_barras,
    p_nombre: datos.nombre,
    p_principio_activo: datos.principio_activo || null,
    p_categoria: datos.categoria,
    p_unidad_medida: datos.unidad_medida,
    p_stock_minimo: stockMin,
    p_id_rancho: datos.id_rancho,
    p_numero_lote: numeroLoteFinal,
    p_fecha_caducidad: datos.fecha_caducidad || null,
    p_ubicacion_anaquel: datos.ubicacion_anaquel || null,
    p_cantidad: Number(datos.cantidad),
    p_motivo_destino: datos.motivo_destino || "Entrada por escaneo",
    p_id_usuario: datos.id_usuario,
    p_costo_unitario:
      datos.costo_unitario !== undefined && datos.costo_unitario !== ""
        ? Number(datos.costo_unitario)
        : null,
  };

  if (!navigator.onLine) {
    encolarOperacionOffline("ENTRADA_RPC", rpcPayload);
    return { offline: true };
  }

  try {
    const { data, error } = await supabase.rpc(
      "registrar_entrada_escaneo",
      rpcPayload,
    );
    if (error) throw error;

    if (datos.stock_maximo !== undefined && datos.stock_maximo !== "") {
      await supabase
        .from("productos_almacen")
        .update({ stock_maximo: stockMax })
        .eq("codigo_barras", datos.codigo_barras);
    }

    return { offline: false, data };
  } catch (err) {
    if (
      !navigator.onLine ||
      (err && err.message && err.message.includes("Failed to fetch"))
    ) {
      encolarOperacionOffline("ENTRADA_RPC", rpcPayload);
      return { offline: true };
    }
    throw err;
  }
}

export async function registrarSalidaOMerma(datos) {
  const insertPayload = {
    uuid_movimiento: crypto.randomUUID(),
    codigo_barras: datos.codigo_barras,
    id_lote_interno: Number(datos.id_lote_interno),
    id_rancho: datos.id_rancho,
    area: datos.area || state.activeAreaFilter || "FARMACIA",
    tipo_movimiento: datos.tipo_movimiento,
    cantidad: Number(datos.cantidad),
    motivo_destino: datos.motivo_destino,
    id_usuario: datos.id_usuario,
  };

  if (!navigator.onLine) {
    encolarOperacionOffline("SALIDA_INSERT", insertPayload);
    return { offline: true };
  }

  try {
    const { error } = await supabase
      .from("movimientos_inventario")
      .insert(insertPayload);
    if (error) throw error;
    return { offline: false };
  } catch (err) {
    if (
      !navigator.onLine ||
      (err && err.message && err.message.includes("Failed to fetch"))
    ) {
      encolarOperacionOffline("SALIDA_INSERT", insertPayload);
      return { offline: true };
    }
    throw err;
  }
}

export async function registrarValeSalidaMultiple({
  items,
  id_rancho,
  tipo_movimiento,
  motivo_destino,
  id_usuario,
}) {
  if (!items || !items.length) {
    throw new Error("El vale no tiene productos agregados.");
  }

  const d = new Date();
  const folio = `VALE-${String(d.getFullYear()).slice(-2)}${String(d.getMonth() + 1).padStart(2, "0")}${String(d.getDate()).padStart(2, "0")}-${Math.floor(1000 + Math.random() * 9000)}`;
  const motivoConFolio = `[${folio}] ${motivo_destino}`;

  const payloads = items.map((item) => ({
    uuid_movimiento: crypto.randomUUID(),
    codigo_barras: item.codigo_barras,
    id_lote_interno: Number(item.id_lote_interno),
    id_rancho,
    area: item.area || state.activeAreaFilter || "FARMACIA",
    tipo_movimiento,
    cantidad: Number(item.cantidad),
    motivo_destino: motivoConFolio,
    id_usuario,
  }));

  if (!navigator.onLine) {
    payloads.forEach((p) => encolarOperacionOffline("SALIDA_INSERT", p));
    return { offline: true, folio, total: payloads.length };
  }

  try {
    const { error } = await supabase
      .from("movimientos_inventario")
      .insert(payloads);
    if (error) throw error;
    return { offline: false, folio, total: payloads.length };
  } catch (err) {
    if (
      !navigator.onLine ||
      (err && err.message && err.message.includes("Failed to fetch"))
    ) {
      payloads.forEach((p) => encolarOperacionOffline("SALIDA_INSERT", p));
      return { offline: true, folio, total: payloads.length };
    }
    throw err;
  }
}

export async function registrarTraspasoEntreRanchos({
  producto,
  id_lote_interno,
  rancho_origen,
  rancho_destino,
  cantidad,
  nota,
  id_usuario,
}) {
  if (!navigator.onLine) {
    throw new Error(
      "Los traspasos entre ranchos requieren conexión a internet activa.",
    );
  }
  if (rancho_origen === rancho_destino) {
    throw new Error("El rancho destino debe ser diferente al rancho origen.");
  }

  const cantNum = Number(cantidad);
  if (cantNum <= 0)
    throw new Error("La cantidad a traspasar debe ser mayor a 0.");

  const { data: loteOrigen, error: errLote } = await supabase
    .from("inventario_lotes")
    .select("*")
    .eq("id_lote_interno", Number(id_lote_interno))
    .single();

  if (errLote || !loteOrigen) throw new Error("No se encontró el lote origen.");
  if (Number(loteOrigen.existencia_actual) < cantNum) {
    throw new Error(
      `Stock insuficiente en lote (${loteOrigen.existencia_actual} disponibles).`,
    );
  }

  const nombreOrigen = RANCH_NAMES[rancho_origen] || rancho_origen;
  const nombreDestino = RANCH_NAMES[rancho_destino] || rancho_destino;
  const extraNota = nota ? ` (${nota})` : "";

  const { error: errSalida } = await supabase
    .from("movimientos_inventario")
    .insert({
      uuid_movimiento: crypto.randomUUID(),
      codigo_barras: producto.codigo_barras,
      id_lote_interno: Number(id_lote_interno),
      id_rancho: rancho_origen,
      area: producto.area || state.activeAreaFilter || "FARMACIA",
      tipo_movimiento: "SALIDA",
      cantidad: cantNum,
      motivo_destino: `Traspaso enviado a ${nombreDestino}${extraNota}`,
      id_usuario,
    });
  if (errSalida) throw errSalida;

  const { error: errEntrada } = await supabase.rpc(
    "registrar_entrada_escaneo",
    {
      p_uuid_movimiento: crypto.randomUUID(),
      p_codigo_barras: producto.codigo_barras,
      p_nombre: producto.nombre,
      p_principio_activo: producto.principio_activo || null,
      p_categoria: producto.categoria,
      p_unidad_medida: producto.unidad_medida,
      p_stock_minimo: Number(producto.stock_minimo || 2),
      p_id_rancho: rancho_destino,
      p_numero_lote: loteOrigen.numero_lote,
      p_fecha_caducidad: loteOrigen.fecha_caducidad || null,
      p_ubicacion_anaquel: loteOrigen.ubicacion_anaquel || null,
      p_cantidad: cantNum,
      p_motivo_destino: `Traspaso recibido de ${nombreOrigen}${extraNota}`,
      p_id_usuario: id_usuario,
      p_costo_unitario: Number(producto.costo_unitario || 0),
    },
  );
  if (errEntrada) throw errEntrada;
}

export async function ajustarStockLoteAdmin({
  id_lote_interno,
  codigo_barras,
  id_rancho,
  area,
  existencia_anterior,
  existencia_nueva,
  motivo,
  id_usuario,
}) {
  const nueva = Number(existencia_nueva);
  const anterior = Number(existencia_anterior);
  if (nueva < 0) throw new Error("La existencia física no puede ser negativa.");

  const diferencia = nueva - anterior;
  if (diferencia === 0) return;

  const { error: errUpdate } = await supabase
    .from("inventario_lotes")
    .update({ existencia_actual: nueva })
    .eq("id_lote_interno", Number(id_lote_interno));

  if (errUpdate) throw errUpdate;

  await supabase.from("movimientos_inventario").insert({
    uuid_movimiento: crypto.randomUUID(),
    codigo_barras,
    id_lote_interno: Number(id_lote_interno),
    id_rancho,
    area: area || state.activeAreaFilter || "FARMACIA",
    tipo_movimiento: "AJUSTE",
    cantidad: Math.abs(diferencia),
    motivo_destino: `Ajuste físico Admin (${anterior} → ${nueva}): ${motivo || "Conteo físico"}`,
    id_usuario,
  });
}

export async function actualizarProductoCatalogo(codigoBarras, cambios) {
  const payloadUpdate = {
    nombre: cambios.nombre,
    principio_activo: cambios.principio_activo || null,
    categoria: cambios.categoria,
    unidad_medida: cambios.unidad_medida,
    stock_minimo: Number(cambios.stock_minimo || 0),
    costo_unitario: Number(cambios.costo_unitario || 0),
  };

  if (cambios.stock_maximo !== undefined) {
    payloadUpdate.stock_maximo = Number(cambios.stock_maximo || 0);
  }

  if (cambios.proveedor_default !== undefined) {
    payloadUpdate.proveedor_default = cambios.proveedor_default || null;
  }

  const { error } = await supabase
    .from("productos_almacen")
    .update(payloadUpdate)
    .eq("codigo_barras", codigoBarras);

  if (error) throw error;
}

export async function obtenerExistenciasRancho(
  idRancho,
  area = state.activeAreaFilter,
) {
  let qLotes = supabase
    .from("inventario_lotes")
    .select("*")
    .eq("id_rancho", idRancho)
    .gt("existencia_actual", 0)
    .order("fecha_caducidad", { ascending: true })
    .range(0, 9999);

  qLotes = aplicarFiltroArea(qLotes, area);

  const { data: lotes, error: errLotes } = await qLotes;
  if (errLotes) throw errLotes;

  let qProd = supabase.from("productos_almacen").select("*").range(0, 9999);

  qProd = aplicarFiltroArea(qProd, area);

  const { data: productos, error: errProd } = await qProd;
  if (errProd) throw errProd;

  const mapaProd = new Map((productos || []).map((p) => [p.codigo_barras, p]));

  state.dbLotes = (lotes || []).map((l) => ({
    ...l,
    productos_almacen: mapaProd.get(l.codigo_barras) || {
      nombre: l.codigo_barras,
      principio_activo: "",
      categoria: "GENERAL",
      unidad_medida: "Pieza",
      stock_minimo: 0,
      stock_maximo: 0,
      costo_unitario: 0,
      factor_conversion: 1,
    },
  }));

  return state.dbLotes;
}

export async function obtenerHistorialKardex(
  idRancho,
  limite = 250,
  area = state.activeAreaFilter,
) {
  let qMovs = supabase
    .from("movimientos_inventario")
    .select("*")
    .eq("id_rancho", idRancho)
    .order("fecha_movimiento", { ascending: false })
    .limit(limite);

  qMovs = aplicarFiltroArea(qMovs, area);

  const { data: movs, error: errMovs } = await qMovs;
  if (errMovs) throw errMovs;

  let qProd = supabase
    .from("productos_almacen")
    .select("codigo_barras, nombre, unidad_medida, costo_unitario, factor_conversion")
    .range(0, 9999);
  qProd = aplicarFiltroArea(qProd, area);

  let qLotes = supabase
    .from("inventario_lotes")
    .select("id_lote_interno, numero_lote")
    .eq("id_rancho", idRancho)
    .range(0, 9999);
  qLotes = aplicarFiltroArea(qLotes, area);

  const [{ data: productos }, { data: lotes }] = await Promise.all([
    qProd,
    qLotes,
  ]);

  const mapaProd = new Map((productos || []).map((p) => [p.codigo_barras, p]));
  const mapaLote = new Map((lotes || []).map((l) => [l.id_lote_interno, l]));

  return (movs || []).map((m) => ({
    ...m,
    productos_almacen: mapaProd.get(m.codigo_barras) || {
      nombre: m.codigo_barras,
      unidad_medida: "",
      costo_unitario: 0,
      factor_conversion: 1,
    },
    inventario_lotes: mapaLote.get(m.id_lote_interno) || { numero_lote: "N/A" },
  }));
}

export async function obtenerAlertasRancho(
  idRancho,
  area = state.activeAreaFilter,
) {
  let qProd = supabase
    .from("productos_almacen")
    .select("*")
    .eq("activo", true)
    .range(0, 9999);
  qProd = aplicarFiltroArea(qProd, area);

  const { data: productos, error: errProd } = await qProd;
  if (errProd) throw errProd;

  let qLotes = supabase
    .from("inventario_lotes")
    .select("*")
    .eq("id_rancho", idRancho)
    .range(0, 9999);
  qLotes = aplicarFiltroArea(qLotes, area);

  const { data: lotes, error: errLotes } = await qLotes;
  if (errLotes) throw errLotes;

  const hoy = new Date();
  const bajoStock = [];
  const pedidoSemanal = [];
  const caducidades = [];

  for (const prod of productos || []) {
    const min = Number(prod.stock_minimo || 0);
    const max = Number(prod.stock_maximo || 0);

    // Productos sobre pedido / sustituidos (0 / 0) no generan alertas de bajo stock
    if (min === 0 && max === 0) continue;

    const lotesProd = (lotes || []).filter(
      (l) => l.codigo_barras === prod.codigo_barras,
    );
    const stockTotal = lotesProd.reduce(
      (acc, l) => acc + Number(l.existencia_actual),
      0,
    );

    const cantidadPedir =
      max > 0 ? Math.max(0, Number((max - stockTotal).toFixed(3))) : 0;

    if (stockTotal <= min) {
      bajoStock.push({
        ...prod,
        stock_minimo: min,
        stock_maximo: max,
        stock_total: stockTotal,
        cantidad_pedir: cantidadPedir,
      });
    }

    if (max > 0 && stockTotal < max) {
      pedidoSemanal.push({
        ...prod,
        stock_minimo: min,
        stock_maximo: max,
        stock_total: stockTotal,
        cantidad_pedir: cantidadPedir,
      });
    }
  }

  for (const lote of lotes || []) {
    if (Number(lote.existencia_actual) <= 0 || !lote.fecha_caducidad) continue;

    const diasRestantes = Math.ceil(
      (new Date(lote.fecha_caducidad) - hoy) / (1000 * 60 * 60 * 24),
    );
    if (diasRestantes <= 30) {
      const prodInfo =
        (productos || []).find((p) => p.codigo_barras === lote.codigo_barras) ||
        {};
      caducidades.push({
        ...lote,
        nombre_producto: prodInfo.nombre || lote.codigo_barras,
        unidad_medida: prodInfo.unidad_medida || "",
        dias_restantes: diasRestantes,
      });
    }
  }

  caducidades.sort((a, b) => a.dias_restantes - b.dias_restantes);

  return { bajoStock, pedidoSemanal, caducidades };
}

export async function obtenerMovimientosPendientes(
  idRancho,
  area = state.activeAreaFilter,
) {
  let qMovs = supabase
    .from("movimientos_inventario")
    .select("*")
    .eq("id_rancho", idRancho)
    .eq("estatus_sincronizacion", "PENDIENTE")
    .order("fecha_movimiento", { ascending: true })
    .range(0, 9999);
  qMovs = aplicarFiltroArea(qMovs, area);

  const { data: movs, error } = await qMovs;
  if (error) throw error;

  let qProd = supabase
    .from("productos_almacen")
    .select("codigo_barras, nombre, unidad_medida")
    .range(0, 9999);
  qProd = aplicarFiltroArea(qProd, area);

  let qLotes = supabase
    .from("inventario_lotes")
    .select("id_lote_interno, numero_lote, fecha_caducidad")
    .eq("id_rancho", idRancho)
    .range(0, 9999);
  qLotes = aplicarFiltroArea(qLotes, area);

  const [{ data: productos }, { data: lotes }] = await Promise.all([
    qProd,
    qLotes,
  ]);

  const mapaProd = new Map((productos || []).map((p) => [p.codigo_barras, p]));
  const mapaLote = new Map((lotes || []).map((l) => [l.id_lote_interno, l]));

  state.dbPendingMovements = (movs || []).map((m) => ({
    ...m,
    productos_almacen: mapaProd.get(m.codigo_barras) || {
      nombre: m.codigo_barras,
      unidad_medida: "",
    },
    inventario_lotes: mapaLote.get(m.id_lote_interno) || {
      numero_lote: "",
      fecha_caducidad: "",
    },
  }));

  return state.dbPendingMovements;
}

export async function marcarMovimientosExportados(idsMovimientos) {
  if (!idsMovimientos.length) return;
  const { error } = await supabase
    .from("movimientos_inventario")
    .update({
      estatus_sincronizacion: "EXPORTADO",
      fecha_sincronizacion: new Date().toISOString(),
    })
    .in("id_movimiento", idsMovimientos);

  if (error) throw error;
}

export async function obtenerResumenGlobalRanchos(
  area = state.activeAreaFilter,
) {
  const productos = await fetchAllRows(() => {
    let q = supabase
      .from("productos_almacen")
      .select("*")
      .eq("activo", true)
      .order("nombre");
    return aplicarFiltroArea(q, area);
  });

  const lotes = await fetchAllRows(() => {
    let q = supabase
      .from("inventario_lotes")
      .select("*")
      .gt("existencia_actual", 0)
      .order("fecha_caducidad", { ascending: true });
    return aplicarFiltroArea(q, area);
  });

  const hace30Dias = new Date();
  hace30Dias.setDate(hace30Dias.getDate() - 30);

  const movsRecientes = await fetchAllRows(() => {
    let q = supabase
      .from("movimientos_inventario")
      .select("*")
      .gte("fecha_movimiento", hace30Dias.toISOString())
      .order("fecha_movimiento", { ascending: false });
    return aplicarFiltroArea(q, area);
  });

  return {
    productos,
    lotes,
    movsRecientes,
  };
}

// ============================================================================
// CÁLCULO DINÁMICO DE MÍNIMOS Y MÁXIMOS POR TEMPORADA (15D / 60D + PICO DIARIO)
// ============================================================================
export async function obtenerSugerenciaMinMaxRancho({
  idRancho,
  area = state.activeAreaFilter,
  diasEntrega = 3,
  diasSeguridad = 2,
  diasCobertura = 7,
}) {
  const hace60Dias = new Date();
  hace60Dias.setDate(hace60Dias.getDate() - 60);

  let qMovs = supabase
    .from("movimientos_inventario")
    .select("codigo_barras, cantidad, fecha_movimiento, motivo_destino")
    .eq("id_rancho", idRancho)
    .eq("tipo_movimiento", "SALIDA")
    .gte("fecha_movimiento", hace60Dias.toISOString())
    .range(0, 9999);

  qMovs = aplicarFiltroArea(qMovs, area);

  const { data: movs, error } = await qMovs;
  if (error) throw error;

  const ahora = Date.now();
  const ms15d = 15 * 24 * 60 * 60 * 1000;
  const ms30d = 30 * 24 * 60 * 60 * 1000;
  const stats = new Map();

  for (const m of movs || []) {
    const motivo = String(m.motivo_destino || "");
    if (motivo.startsWith("Traspaso")) continue;

    const code = m.codigo_barras;
    const cant = Number(m.cantidad || 0);
    if (cant <= 0) continue;

    const fechaMs = new Date(m.fecha_movimiento).getTime();
    const diaKey = new Date(fechaMs).toISOString().slice(0, 10);

    if (!stats.has(code)) {
      stats.set(code, { sum15: 0, sum60: 0, porDia30: new Map() });
    }

    const reg = stats.get(code);
    reg.sum60 += cant;
    if (ahora - fechaMs <= ms15d) reg.sum15 += cant;
    if (ahora - fechaMs <= ms30d) {
      reg.porDia30.set(diaKey, (reg.porDia30.get(diaKey) || 0) + cant);
    }
  }

  const mapaSugerencias = new Map();

  for (const [code, reg] of stats.entries()) {
    if (reg.sum60 <= 0) continue;

    const c15 = reg.sum15 / 15;
    const c60 = reg.sum60 / 60;
    const cOperativo = c15 * 0.65 + c60 * 0.35;

    let picoDia = 0;
    for (const valDia of reg.porDia30.values()) {
      if (valDia > picoDia) picoDia = valDia;
    }

    const minCalculado = cOperativo * (diasEntrega + diasSeguridad);
    const minSugerido = Math.max(1, Math.ceil(Math.max(minCalculado, picoDia)));
    const maxSugerido = Math.max(
      minSugerido + 1,
      Math.ceil(minSugerido + cOperativo * diasCobertura),
    );

    const tendencia =
      c15 > c60 * 1.25 ? "ALZA" : c15 < c60 * 0.75 ? "BAJA" : "ESTABLE";

    mapaSugerencias.set(code, {
      consumo_diario_op: Number(cOperativo.toFixed(2)),
      pico_diario_30d: Number(picoDia.toFixed(2)),
      min_sugerido: minSugerido,
      max_sugerido: maxSugerido,
      tendencia,
    });
  }

  return mapaSugerencias;
}
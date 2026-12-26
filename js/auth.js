// js/auth.js
import { supabase, SESSION_KEY, RANCH_NAMES, state } from "./config.js?v=14";

const ROLES_PERMITIDOS_ALMACEN = [
  "ADMIN",
  "ENTRADAS",
  "RECEPCION",
  "FARMACIA",
  "ALMACEN",
  "DIESEL",
  "INGE_CAMPO",
  "TECNICO_MNT",
  "SOLICITANTE_MNT",
  "MANTENIMIENTO",
  "COMPRAS",
  "CONSULTA_SALIDAS",
];

export function esRolSoloEntradas(rol) {
  const r = String(rol || "")
    .trim()
    .toUpperCase();
  return r === "ENTRADAS" || r === "RECEPCION";
}

export function esRolSoloSalidas(rol) {
  const r = String(rol || "")
    .trim()
    .toUpperCase();
  return r === "CONSULTA_SALIDAS";
}

export function obtenerAreaPorRol(rol) {
  const r = String(rol || "")
    .trim()
    .toUpperCase();
  if (
    r === "ENTRADAS" ||
    r === "RECEPCION" ||
    r === "COMPRAS" ||
    r === "CONSULTA_SALIDAS"
  ) {
    return "TODAS";
  }
  if (r === "FARMACIA") return "FARMACIA";
  if (r === "TECNICO_MNT" || r === "SOLICITANTE_MNT" || r === "MANTENIMIENTO") {
    return "MANTENIMIENTO";
  }
  if (r === "DIESEL" || r === "ALMACEN" || r === "INGE_CAMPO") {
    return "ALMACEN";
  }
  return "TODAS"; // ADMIN
}

export async function cargarRanchosActivos() {
  const respaldo = Object.entries(RANCH_NAMES).map(([id_rancho, nombre]) => ({
    id_rancho,
    nombre,
  }));

  if (!supabase) return respaldo;

  try {
    const { data, error } = await supabase
      .from("ranchos")
      .select("id_rancho, nombre")
      .eq("activo", true)
      .order("nombre");

    if (error || !data || data.length === 0) {
      return respaldo;
    }
    return data;
  } catch (err) {
    console.warn("Cargando ranchos locales de respaldo:", err);
    return respaldo;
  }
}

export async function iniciarSesionConPin(idRancho, pin) {
  if (!supabase) {
    throw new Error("Sin conexión con el servidor de base de datos.");
  }

  const { data, error } = await supabase
    .from("usuarios_roles")
    .select("id_usuario, nombre, rol, id_rancho, activo")
    .eq("pin", pin.trim())
    .eq("activo", true)
    .or(`id_rancho.eq.${idRancho},id_rancho.is.null`);

  if (error) throw error;

  if (!data || data.length === 0) {
    throw new Error(
      `PIN incorrecto o sin permiso para ${RANCH_NAMES[idRancho] || idRancho}.`,
    );
  }

  const candidatos = data.filter((u) =>
    ROLES_PERMITIDOS_ALMACEN.includes(String(u.rol || "").toUpperCase()),
  );

  if (candidatos.length === 0) {
    throw new Error("Tu rol no tiene acceso al módulo de Farmacia y Almacén.");
  }

  // Prioriza el usuario asignado específicamente al rancho seleccionado sobre los globales
  const usuarioElegido =
    candidatos.find((u) => u.id_rancho === idRancho) || candidatos[0];

  const areaAsignada = obtenerAreaPorRol(usuarioElegido.rol);

  const sesion = {
    id_usuario: usuarioElegido.id_usuario,
    nombre: usuarioElegido.nombre,
    rol: usuarioElegido.rol,
    id_rancho: idRancho,
    area_asignada: areaAsignada,
  };

  state.currentUser = sesion;
  state.activeRanchId = idRancho;
  state.activeAreaFilter = areaAsignada;
  localStorage.setItem(SESSION_KEY, JSON.stringify(sesion));
  return sesion;
}

export function restaurarSesion() {
  const raw = localStorage.getItem(SESSION_KEY);
  if (!raw) return null;
  try {
    const sesion = JSON.parse(raw);
    const areaAsignada = obtenerAreaPorRol(sesion.rol);
    sesion.area_asignada = areaAsignada;
    state.currentUser = sesion;
    state.activeRanchId = sesion.id_rancho;
    state.activeAreaFilter = areaAsignada;
    return sesion;
  } catch {
    return null;
  }
}

export function cerrarSesion() {
  state.currentUser = null;
  state.activeAreaFilter = "TODAS";
  localStorage.removeItem(SESSION_KEY);
}
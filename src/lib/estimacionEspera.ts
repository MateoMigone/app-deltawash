import type { TurnoActivo } from "@/types/lavadero";

// ============================================================================
// DEFAULT CONFIGURABLE PARAMETERS (Concurrent Capacity Model)
// ============================================================================
export const CAPACIDAD_SIMULTANEA_DEFAULT = 4;
export const TIEMPO_PROMEDIO_LAVADO_DEFAULT = 35; // minutes

export interface ParametrosEstimacion {
  autosEnLavado: number;
  autosEnCola: number;
  capacidad?: number;
  tiempoPromedioLavado?: number;
}

export interface ResultadoEstimacion {
  autosEnLavado: number;
  autosEnCola: number;
  capacidad: number;
  tiempoPromedioLavado: number;
  intervaloLiberacion: number;
  esperaMinutos: number;
  lavadoMinutos: number;
  totalMinutos: number;
  esperaMinutosRedondeado: number;
  totalMinutosRedondeado: number;
  posicionEnCola: number;
  hayCapacidadDisponible: boolean;
}

export interface EstimacionTurnoIndividual extends ResultadoEstimacion {
  turnoId: string;
  estadoEfectivo: TurnoActivo["estado"];
  vehiculosEsperandoAntes: number;
  participaEnCalculo: boolean;
}

/**
 * Normalizes washing and queued vehicle counts to guarantee no vehicles remain
 * waiting while wash bays are still available.
 */
export function normalizarCantidadesCola(
  autosEnLavadoRaw: number,
  autosEnColaRaw: number,
  capacidadInput: number = CAPACIDAD_SIMULTANEA_DEFAULT
): { autosEnLavado: number; autosEnCola: number; capacidad: number } {
  const capacidad = Math.max(1, Number(capacidadInput) || CAPACIDAD_SIMULTANEA_DEFAULT);
  const lavadoInicial = Math.max(0, Math.floor(autosEnLavadoRaw));
  const colaInicial = Math.max(0, Math.floor(autosEnColaRaw));

  if (lavadoInicial < capacidad && colaInicial > 0) {
    const espaciosLibres = capacidad - lavadoInicial;
    const promovidos = Math.min(espaciosLibres, colaInicial);
    return {
      autosEnLavado: lavadoInicial + promovidos,
      autosEnCola: colaInicial - promovidos,
      capacidad,
    };
  }

  return {
    autosEnLavado: lavadoInicial,
    autosEnCola: colaInicial,
    capacidad,
  };
}

/**
 * Centralized wait-time estimation function for an incoming vehicle.
 *
 * Concurrent processing capacity & progressive release model:
 * - intervaloLiberacion = tiempoPromedioLavado / capacidad (e.g. 35 / 4 = 8.75 min)
 * - Case A (capacity available: autosEnLavado < capacidad and autosEnCola === 0):
 *     esperaMinutos = 0
 *     totalMinutos = tiempoPromedioLavado
 * - Case B (all bays occupied):
 *     esperaMinutos = (autosEnCola + 1) * intervaloLiberacion
 *     totalMinutos = esperaMinutos + tiempoPromedioLavado
 */
export function calcularEspera({
  autosEnLavado: autosEnLavadoInput,
  autosEnCola: autosEnColaInput,
  capacidad: capacidadInput = CAPACIDAD_SIMULTANEA_DEFAULT,
  tiempoPromedioLavado: tiempoInput = TIEMPO_PROMEDIO_LAVADO_DEFAULT,
}: ParametrosEstimacion): ResultadoEstimacion {
  const tiempoPromedioLavado =
    Number(tiempoInput) > 0
      ? Number(tiempoInput)
      : TIEMPO_PROMEDIO_LAVADO_DEFAULT;

  const { autosEnLavado, autosEnCola, capacidad } = normalizarCantidadesCola(
    autosEnLavadoInput,
    autosEnColaInput,
    capacidadInput
  );

  const intervaloLiberacion = tiempoPromedioLavado / capacidad;

  // Case A: Free bay capacity with no queue -> wash starts immediately
  if (autosEnLavado < capacidad && autosEnCola === 0) {
    return {
      autosEnLavado,
      autosEnCola,
      capacidad,
      tiempoPromedioLavado,
      intervaloLiberacion,
      esperaMinutos: 0,
      lavadoMinutos: tiempoPromedioLavado,
      totalMinutos: tiempoPromedioLavado,
      esperaMinutosRedondeado: 0,
      totalMinutosRedondeado: Math.round(tiempoPromedioLavado),
      posicionEnCola: 0,
      hayCapacidadDisponible: true,
    };
  }

  // Case B: All bays occupied -> new arrival is placed at the end of the queue
  const posicionEnCola = autosEnCola + 1;
  const esperaMinutos = posicionEnCola * intervaloLiberacion;
  const totalMinutos = esperaMinutos + tiempoPromedioLavado;

  return {
    autosEnLavado,
    autosEnCola,
    capacidad,
    tiempoPromedioLavado,
    intervaloLiberacion,
    esperaMinutos,
    lavadoMinutos: tiempoPromedioLavado,
    totalMinutos,
    esperaMinutosRedondeado: Math.round(esperaMinutos),
    totalMinutosRedondeado: Math.round(totalMinutos),
    posicionEnCola,
    hayCapacidadDisponible: false,
  };
}

/**
 * Sorts a list of active tickets strictly in FIFO (First In, First Out) order
 * by their `creadoEn` creation timestamp.
 */
export function ordenarTurnosFIFO(turnos: TurnoActivo[]): TurnoActivo[] {
  return [...turnos].sort((a, b) => {
    const tA = a.creadoEn ? a.creadoEn.toMillis() : Number.MAX_SAFE_INTEGER;
    const tB = b.creadoEn ? b.creadoEn.toMillis() : Number.MAX_SAFE_INTEGER;
    return tA - tB;
  });
}

/**
 * Normalizes active tickets in memory according to concurrent bay capacity.
 * Inactive states ("pendiente_llave", "listo", "cancelado") are excluded from the queue.
 * If fewer than `capacidad` vehicles are in "lavado" while vehicles are in "espera",
 * the earliest queued vehicles (FIFO) are selected for promotion to free bays.
 */
export function obtenerColaNormalizada(
  turnos: TurnoActivo[],
  capacidadInput: number = CAPACIDAD_SIMULTANEA_DEFAULT
): {
  enLavadoEfectivos: TurnoActivo[];
  enEsperaEfectivos: TurnoActivo[];
  turnosParaPromoverALavado: TurnoActivo[];
  capacidad: number;
} {
  const capacidad = Math.max(
    1,
    Number(capacidadInput) || CAPACIDAD_SIMULTANEA_DEFAULT
  );
  const ordenados = ordenarTurnosFIFO(turnos);

  const enLavadoActuales = ordenados.filter((t) => t.estado === "lavado");
  const enEsperaActuales = ordenados.filter((t) => t.estado === "espera");

  const espaciosLibres = Math.max(0, capacidad - enLavadoActuales.length);
  const cantidadAPromover = Math.min(espaciosLibres, enEsperaActuales.length);

  const turnosParaPromoverALavado = enEsperaActuales.slice(
    0,
    cantidadAPromover
  );
  const enLavadoEfectivos = [
    ...enLavadoActuales,
    ...turnosParaPromoverALavado.map((t) => ({
      ...t,
      estado: "lavado" as const,
    })),
  ];
  const enEsperaEfectivos = enEsperaActuales.slice(cantidadAPromover);

  return {
    enLavadoEfectivos,
    enEsperaEfectivos,
    turnosParaPromoverALavado,
    capacidad,
  };
}

/**
 * Computes the overall car wash estimate (for the next incoming vehicle)
 * from the full active ticket list.
 * Explicitly excludes "pendiente_llave", "listo", and "cancelado".
 */
export function calcularEstimacionGeneralLavadero(
  turnos: TurnoActivo[],
  capacidadInput: number = CAPACIDAD_SIMULTANEA_DEFAULT,
  tiempoPromedioLavadoInput: number = TIEMPO_PROMEDIO_LAVADO_DEFAULT
): ResultadoEstimacion {
  const { enLavadoEfectivos, enEsperaEfectivos, capacidad } =
    obtenerColaNormalizada(turnos, capacidadInput);

  return calcularEspera({
    autosEnLavado: enLavadoEfectivos.length,
    autosEnCola: enEsperaEfectivos.length,
    capacidad,
    tiempoPromedioLavado: tiempoPromedioLavadoInput,
  });
}

/**
 * Computes the individual estimate for a specific registered vehicle (used in /tracker/[id] and /admin).
 *
 * - If the vehicle is in "espera" at index `idx` (0-based, i.e., `idx` cars waiting ahead):
 *     esperaMinutos = (idx + 1) * intervaloLiberacion
 *     totalMinutos = esperaMinutos + tiempoPromedioLavado
 * - If the vehicle is in "lavado" (or effectively promoted due to free bay capacity):
 *     esperaMinutos = 0
 *     totalMinutos = tiempoPromedioLavado
 * - If the vehicle is in "pendiente_llave":
 *     Does not affect other vehicles' workload, but projects wait time if keys are handed in now.
 * - If the vehicle is in "listo" or "cancelado":
 *     esperaMinutos = 0, totalMinutos = 0.
 */
export function calcularEstimacionParaTurno(
  turnoObjetivo: TurnoActivo,
  todosLosTurnos: TurnoActivo[],
  capacidadInput: number = CAPACIDAD_SIMULTANEA_DEFAULT,
  tiempoPromedioLavadoInput: number = TIEMPO_PROMEDIO_LAVADO_DEFAULT
): EstimacionTurnoIndividual {
  const tiempoPromedioLavado =
    Number(tiempoPromedioLavadoInput) > 0
      ? Number(tiempoPromedioLavadoInput)
      : TIEMPO_PROMEDIO_LAVADO_DEFAULT;

  const { enLavadoEfectivos, enEsperaEfectivos, capacidad } =
    obtenerColaNormalizada(todosLosTurnos, capacidadInput);

  const intervaloLiberacion = tiempoPromedioLavado / capacidad;
  const autosEnLavado = enLavadoEfectivos.length;
  const autosEnCola = enEsperaEfectivos.length;

  // 1. Check if vehicle is effectively washing
  const estaEnLavadoEfectivo = enLavadoEfectivos.some(
    (t) => t.id === turnoObjetivo.id
  );
  if (estaEnLavadoEfectivo || turnoObjetivo.estado === "lavado") {
    return {
      turnoId: turnoObjetivo.id,
      estadoEfectivo: "lavado",
      participaEnCalculo: true,
      vehiculosEsperandoAntes: 0,
      posicionEnCola: 0,
      autosEnLavado,
      autosEnCola,
      capacidad,
      tiempoPromedioLavado,
      intervaloLiberacion,
      esperaMinutos: 0,
      lavadoMinutos: tiempoPromedioLavado,
      totalMinutos: tiempoPromedioLavado,
      esperaMinutosRedondeado: 0,
      totalMinutosRedondeado: Math.round(tiempoPromedioLavado),
      hayCapacidadDisponible: autosEnLavado < capacidad,
    };
  }

  // 2. Check if vehicle is in the effective FIFO waiting queue
  const indiceEnCola = enEsperaEfectivos.findIndex(
    (t) => t.id === turnoObjetivo.id
  );
  if (indiceEnCola !== -1) {
    const vehiculosEsperandoAntes = indiceEnCola;
    const posicionEnCola = vehiculosEsperandoAntes + 1;
    const esperaMinutos = posicionEnCola * intervaloLiberacion;
    const totalMinutos = esperaMinutos + tiempoPromedioLavado;

    return {
      turnoId: turnoObjetivo.id,
      estadoEfectivo: "espera",
      participaEnCalculo: true,
      vehiculosEsperandoAntes,
      posicionEnCola,
      autosEnLavado,
      autosEnCola,
      capacidad,
      tiempoPromedioLavado,
      intervaloLiberacion,
      esperaMinutos,
      lavadoMinutos: tiempoPromedioLavado,
      totalMinutos,
      esperaMinutosRedondeado: Math.round(esperaMinutos),
      totalMinutosRedondeado: Math.round(totalMinutos),
      hayCapacidadDisponible: false,
    };
  }

  // 3. If in "pendiente_llave": excluded from active workload, but projects wait time if confirmed now
  if (turnoObjetivo.estado === "pendiente_llave") {
    const proyeccion = calcularEspera({
      autosEnLavado,
      autosEnCola,
      capacidad,
      tiempoPromedioLavado,
    });

    return {
      ...proyeccion,
      turnoId: turnoObjetivo.id,
      estadoEfectivo: "pendiente_llave",
      participaEnCalculo: false,
      vehiculosEsperandoAntes: proyeccion.hayCapacidadDisponible
        ? 0
        : autosEnCola,
    };
  }

  // 4. Terminal states ("listo" or "cancelado")
  return {
    turnoId: turnoObjetivo.id,
    estadoEfectivo: turnoObjetivo.estado,
    participaEnCalculo: false,
    vehiculosEsperandoAntes: 0,
    posicionEnCola: 0,
    autosEnLavado,
    autosEnCola,
    capacidad,
    tiempoPromedioLavado,
    intervaloLiberacion,
    esperaMinutos: 0,
    lavadoMinutos: 0,
    totalMinutos: 0,
    esperaMinutosRedondeado: 0,
    totalMinutosRedondeado: 0,
    hayCapacidadDisponible: autosEnLavado < capacidad,
  };
}

/**
 * Formats a minute value preserving decimal precision when fractional (e.g. 8,75 or 17,5),
 * or returning a clean integer string when exact (e.g. 0 or 35).
 */
export function formatearMinutosDecimal(minutos: number): string {
  if (Number.isInteger(minutos)) {
    return `${minutos}`;
  }
  return minutos
    .toFixed(2)
    .replace(/\.?0+$/, "")
    .replace(".", ",");
}

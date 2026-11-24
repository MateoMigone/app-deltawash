import type { TurnoActivo } from "@/types/lavadero";

// ============================================================================
// PARÁMETROS INICIALES CONFIGURABLES (Sección 2 de la Especificación Técnica)
// ============================================================================
export const CAPACIDAD_SIMULTANEA_DEFAULT = 4;
export const TIEMPO_PROMEDIO_LAVADO_DEFAULT = 35; // minutos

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
 * Normaliza la cantidad de vehículos en lavado y en cola garantizando que
 * no existan vehículos esperando mientras haya espacios disponibles (Sección 7).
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
 * Función centralizada de estimación de espera para un nuevo ingreso (Sección 3 y 7).
 *
 * Modelo de capacidad de procesamiento y liberación progresiva:
 * - intervaloLiberacion = tiempoPromedioLavado / capacidad (ej: 35 / 4 = 8.75 min)
 * - Caso A (hay capacidad disponible: autosEnLavado < capacidad y autosEnCola === 0):
 *     esperaMinutos = 0
 *     totalMinutos = tiempoPromedioLavado
 * - Caso B (los espacios están ocupados):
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

  // Caso A: Existe capacidad libre y no hay cola -> comienza inmediatamente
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

  // Caso B: Los espacios están ocupados -> el nuevo vehículo se ubica al final de la cola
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
 * Ordena una lista de turnos respetando estrictamente FIFO (First In, First Out)
 * según la marca de tiempo `creadoEn`.
 */
export function ordenarTurnosFIFO(turnos: TurnoActivo[]): TurnoActivo[] {
  return [...turnos].sort((a, b) => {
    const tA = a.creadoEn ? a.creadoEn.toMillis() : Number.MAX_SAFE_INTEGER;
    const tB = b.creadoEn ? b.creadoEn.toMillis() : Number.MAX_SAFE_INTEGER;
    return tA - tB;
  });
}

/**
 * Normaliza la lista de turnos activos en memoria según la capacidad simultánea.
 * Los estados "pendiente_llave", "listo" y "cancelado" NO participan en la cola de lavado (Sección 4).
 * Si hay menos de `capacidad` autos en "lavado" y existen autos en "espera",
 * los primeros en "espera" (FIFO) pasan a ocupar los espacios libres.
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
 * Calcula la estimación general del lavadero (para un próximo vehículo que ingrese)
 * a partir de la lista completa de turnos activos.
 * Excluye explícitamente "pendiente_llave", "listo" y "cancelado" (Sección 4).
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
 * Calcula la estimación específica para un vehículo registrado (usado en /tracker/[id] y /admin).
 *
 * - Si el vehículo está en "espera" en la posición `idx` (0-based, es decir tiene `idx` vehículos esperando antes):
 *     esperaMinutos = (idx + 1) * intervaloLiberacion
 *     totalMinutos = esperaMinutos + tiempoPromedioLavado
 * - Si el vehículo está en "lavado" (o fue promovido por disponibilidad de capacidad):
 *     esperaMinutos = 0
 *     totalMinutos = tiempoPromedioLavado
 * - Si el vehículo está en "pendiente_llave":
 *     No participa en el cálculo de los demás (Sección 4), pero proyecta cuánto esperaría
 *     si entrega la llave en este instante (usando calcularEspera con la carga actual).
 * - Si el vehículo está en "listo" o "cancelado":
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

  // 1. Verificar si está en lavado efectivo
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

  // 2. Verificar si está en la cola de espera efectiva (FIFO)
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

  // 3. Si está en "pendiente_llave": no ocupa lugar aún, pero le informamos la estimación si confirma llave ahora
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

  // 4. Estado "listo" o "cancelado"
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
 * Formatea un valor en minutos conservando la precisión decimal cuando existe (ej: 8,75 o 17,5)
 * o mostrándolo entero cuando es exacto (ej: 0 o 35).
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

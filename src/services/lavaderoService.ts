import {
  collection,
  doc,
  addDoc,
  updateDoc,
  setDoc,
  getDocs,
  onSnapshot,
  query,
  orderBy,
  serverTimestamp,
  writeBatch,
  Unsubscribe,
} from "firebase/firestore";
import { db } from "@/lib/firebase";
import {
  ConfiguracionGlobal,
  EstadoTurno,
  TurnoActivo,
} from "@/types/lavadero";
import {
  CAPACIDAD_SIMULTANEA_DEFAULT,
  TIEMPO_PROMEDIO_LAVADO_DEFAULT,
  obtenerColaNormalizada,
  ordenarTurnosFIFO,
} from "@/lib/estimacionEspera";

// Nombres de colecciones y documentos en Firestore
export const COLECCION_TURNOS_ACTIVOS = "turnos_activos";
export const COLECCION_HISTORIAL = "historial_lavados";
export const COLECCION_CONFIGURACION = "configuracion";
export const DOC_CONFIG_GLOBAL = "global";

export const CONFIGURACION_POR_DEFECTO: ConfiguracionGlobal = {
  semaforo_publico_activo: true,
  minutos_promedio_por_auto: TIEMPO_PROMEDIO_LAVADO_DEFAULT,
  capacidad_simultanea: CAPACIDAD_SIMULTANEA_DEFAULT,
};

/**
 * Helper interno para obtener los turnos activos actuales ordenados FIFO
 * si no fueron provistos por parámetro.
 */
async function obtenerTurnosActivosSnapshot(): Promise<TurnoActivo[]> {
  const q = query(
    collection(db, COLECCION_TURNOS_ACTIVOS),
    orderBy("creadoEn", "asc")
  );
  const snap = await getDocs(q);
  return snap.docs.map((docSnap) => {
    const data = docSnap.data();
    return {
      id: docSnap.id,
      patente: data.patente ?? "",
      telefono: data.telefono ?? undefined,
      estado: (data.estado as EstadoTurno) ?? "pendiente_llave",
      creadoEn: data.creadoEn ?? null,
      iniciadoLavadoEn: data.iniciadoLavadoEn ?? null,
    };
  });
}

/**
 * 1. Crear nuevo turno al escanear el QR en /checkin
 * Estado inicial: "pendiente_llave" (no participa en el cálculo de espera hasta entregar llave)
 */
export async function crearTurnoCheckin(
  patenteInput: string,
  telefonoInput?: string
): Promise<string> {
  const patenteLimpia = patenteInput.trim().toUpperCase().replace(/\s+/g, "");
  const telefonoLimpio = telefonoInput?.trim() || "";

  if (!patenteLimpia) {
    throw new Error("La patente es obligatoria.");
  }

  const docRef = await addDoc(collection(db, COLECCION_TURNOS_ACTIVOS), {
    patente: patenteLimpia,
    ...(telefonoLimpio ? { telefono: telefonoLimpio } : {}),
    estado: "pendiente_llave" satisfies EstadoTurno,
    creadoEn: serverTimestamp(),
  });

  return docRef.id;
}

/**
 * 2. Suscripción en tiempo real a todos los turnos activos (ordenados FIFO por creadoEn)
 */
export function suscribirTurnosActivos(
  callback: (turnos: TurnoActivo[]) => void,
  onError?: (error: Error) => void
): Unsubscribe {
  const q = query(
    collection(db, COLECCION_TURNOS_ACTIVOS),
    orderBy("creadoEn", "asc")
  );

  return onSnapshot(
    q,
    (snapshot) => {
      const turnos: TurnoActivo[] = snapshot.docs.map((docSnap) => {
        const data = docSnap.data();
        return {
          id: docSnap.id,
          patente: data.patente ?? "",
          telefono: data.telefono ?? undefined,
          estado: (data.estado as EstadoTurno) ?? "pendiente_llave",
          creadoEn: data.creadoEn ?? null,
          iniciadoLavadoEn: data.iniciadoLavadoEn ?? null,
        };
      });
      callback(ordenarTurnosFIFO(turnos));
    },
    (error) => {
      console.error("Error escuchando turnos_activos:", error);
      onError?.(error);
    }
  );
}

/**
 * 3. Suscripción en tiempo real a un turno específico por ID
 */
export function suscribirTurnoPorId(
  turnoId: string,
  callback: (turno: TurnoActivo | null) => void,
  onError?: (error: Error) => void
): Unsubscribe {
  const docRef = doc(db, COLECCION_TURNOS_ACTIVOS, turnoId);

  return onSnapshot(
    docRef,
    (docSnap) => {
      if (!docSnap.exists()) {
        callback(null);
        return;
      }
      const data = docSnap.data();
      callback({
        id: docSnap.id,
        patente: data.patente ?? "",
        telefono: data.telefono ?? undefined,
        estado: (data.estado as EstadoTurno) ?? "pendiente_llave",
        creadoEn: data.creadoEn ?? null,
        iniciadoLavadoEn: data.iniciadoLavadoEn ?? null,
      });
    },
    (error) => {
      console.error(`Error escuchando el turno ${turnoId}:`, error);
      onError?.(error);
    }
  );
}

/**
 * 4. Confirmar recepción de llave física en caja:
 * - Si hay capacidad disponible (< capacidad autos en lavado y 0 en espera),
 *   el vehículo comienza a lavarse inmediatamente ("lavado").
 * - Si los puestos están ocupados, ingresa a la cola ("espera") en orden FIFO.
 */
export async function confirmarRecepcionLlave(
  turnoId: string,
  turnosActuales?: TurnoActivo[],
  capacidad: number = CAPACIDAD_SIMULTANEA_DEFAULT
): Promise<void> {
  const lista = turnosActuales ?? (await obtenerTurnosActivosSnapshot());
  const { enLavadoEfectivos, enEsperaEfectivos, turnosParaPromoverALavado } =
    obtenerColaNormalizada(lista, capacidad);

  const batch = writeBatch(db);

  // Si había autos en espera con capacidad libre, normalizarlos primero
  for (const t of turnosParaPromoverALavado) {
    batch.update(doc(db, COLECCION_TURNOS_ACTIVOS, t.id), {
      estado: "lavado" satisfies EstadoTurno,
      iniciadoLavadoEn: serverTimestamp(),
    });
  }

  const hayLugarInmediato =
    enLavadoEfectivos.length < capacidad && enEsperaEfectivos.length === 0;

  const nuevoEstado: EstadoTurno = hayLugarInmediato ? "lavado" : "espera";

  batch.update(doc(db, COLECCION_TURNOS_ACTIVOS, turnoId), {
    estado: nuevoEstado,
    ...(nuevoEstado === "lavado"
      ? { iniciadoLavadoEn: serverTimestamp() }
      : {}),
  });

  await batch.commit();
}

/**
 * 5. Cambiar estado de un turno manualmente (ej. Pasar a Lavado)
 */
export async function cambiarEstadoTurno(
  turnoId: string,
  nuevoEstado: Exclude<EstadoTurno, "listo">
): Promise<void> {
  const docRef = doc(db, COLECCION_TURNOS_ACTIVOS, turnoId);
  await updateDoc(docRef, {
    estado: nuevoEstado,
    ...(nuevoEstado === "lavado"
      ? { iniciadoLavadoEn: serverTimestamp() }
      : {}),
  });
}

/**
 * 6. Marcar auto como "listo" (Finalizar lavado - Sección 5):
 * 1. El vehículo deja de contar como vehículo en proceso ("listo").
 * 2. Se actualiza la cantidad de espacios ocupados.
 * 3. Si hay vehículos esperando en "espera", el primero de la cola FIFO pasa automáticamente a "lavado".
 * 4. Incluye el bloque comentado para el futuro Webhook de WhatsApp.
 */
export async function marcarTurnoListo(
  turno: TurnoActivo,
  turnosActuales?: TurnoActivo[],
  capacidad: number = CAPACIDAD_SIMULTANEA_DEFAULT
): Promise<void> {
  const lista = turnosActuales ?? (await obtenerTurnosActivosSnapshot());
  const ordenados = ordenarTurnosFIFO(lista);

  // Vehículos que siguen en lavado (excluyendo el que acaba de finalizar)
  const restantesEnLavado = ordenados.filter(
    (t) => t.estado === "lavado" && t.id !== turno.id
  );
  const enEsperaFIFO = ordenados.filter(
    (t) => t.estado === "espera" && t.id !== turno.id
  );

  const espaciosLibres = Math.max(0, capacidad - restantesEnLavado.length);
  const promovidosALavado = enEsperaFIFO.slice(0, espaciosLibres);

  const batch = writeBatch(db);

  // 1. Marcar el vehículo actual como "listo"
  const docRef = doc(db, COLECCION_TURNOS_ACTIVOS, turno.id);
  batch.update(docRef, {
    estado: "listo" satisfies EstadoTurno,
  });

  // 2. Promover automáticamente al primero (o primeros) de la cola FIFO a "lavado"
  for (const siguiente of promovidosALavado) {
    batch.update(doc(db, COLECCION_TURNOS_ACTIVOS, siguiente.id), {
      estado: "lavado" satisfies EstadoTurno,
      iniciadoLavadoEn: serverTimestamp(),
    });
  }

  await batch.commit();

  // ============================================================================
  // FUTURA INTEGRACIÓN CON WHATSAPP API (WEBHOOK)
  // ============================================================================
  // if (turno.telefono) {
  //   try {
  //     await fetch("/api/webhooks/whatsapp", {
  //       method: "POST",
  //       headers: { "Content-Type": "application/json" },
  //       body: JSON.stringify({
  //         telefono: turno.telefono,
  //         patente: turno.patente,
  //         turnoId: turno.id,
  //         mensaje: `¡Hola! Tu vehículo patente ${turno.patente} ya está listo para retirar en Deltawash.`,
  //       }),
  //     });
  //   } catch (webhookError) {
  //     console.error("Error al enviar notificación de WhatsApp:", webhookError);
  //   }
  // }
  // ============================================================================
}

/**
 * 7. Cancelar un turno activo (en "pendiente_llave", "espera" o "lavado" - Sección 4, 6 y 11):
 * - Lo registra en historial_lavados con estado "cancelado" y lo retira de turnos_activos.
 * - Si el vehículo cancelado estaba en "lavado" y hay autos en "espera",
 *   libera capacidad y promueve automáticamente al primero de la cola FIFO a "lavado".
 */
export async function cancelarTurno(
  turno: TurnoActivo,
  turnosActuales?: TurnoActivo[],
  capacidad: number = CAPACIDAD_SIMULTANEA_DEFAULT
): Promise<void> {
  const lista = turnosActuales ?? (await obtenerTurnosActivosSnapshot());
  const ordenados = ordenarTurnosFIFO(lista);

  const restantesEnLavado = ordenados.filter(
    (t) => t.estado === "lavado" && t.id !== turno.id
  );
  const enEsperaFIFO = ordenados.filter(
    (t) => t.estado === "espera" && t.id !== turno.id
  );

  const espaciosLibres = Math.max(0, capacidad - restantesEnLavado.length);
  const promovidosALavado = enEsperaFIFO.slice(0, espaciosLibres);

  const batch = writeBatch(db);

  const turnoActivoRef = doc(db, COLECCION_TURNOS_ACTIVOS, turno.id);
  const historialRef = doc(db, COLECCION_HISTORIAL, turno.id);

  batch.set(historialRef, {
    patente: turno.patente,
    ...(turno.telefono ? { telefono: turno.telefono } : {}),
    estado: "cancelado" satisfies EstadoTurno,
    creadoEn: turno.creadoEn ?? serverTimestamp(),
    finalizadoEn: serverTimestamp(),
  });

  batch.delete(turnoActivoRef);

  // Si liberó un puesto de lavado, promover al primero de la cola FIFO
  for (const siguiente of promovidosALavado) {
    batch.update(doc(db, COLECCION_TURNOS_ACTIVOS, siguiente.id), {
      estado: "lavado" satisfies EstadoTurno,
      iniciadoLavadoEn: serverTimestamp(),
    });
  }

  await batch.commit();
}

/**
 * 8. Normalizar la cola en Firestore si existen vehículos en "espera" mientras hay
 * capacidad de lavado libre (Sección 7).
 */
export async function normalizarColaEnFirestore(
  turnosActuales: TurnoActivo[],
  capacidad: number = CAPACIDAD_SIMULTANEA_DEFAULT
): Promise<number> {
  const { turnosParaPromoverALavado } = obtenerColaNormalizada(
    turnosActuales,
    capacidad
  );

  if (turnosParaPromoverALavado.length === 0) {
    return 0;
  }

  const batch = writeBatch(db);
  for (const t of turnosParaPromoverALavado) {
    batch.update(doc(db, COLECCION_TURNOS_ACTIVOS, t.id), {
      estado: "lavado" satisfies EstadoTurno,
      iniciadoLavadoEn: serverTimestamp(),
    });
  }

  await batch.commit();
  return turnosParaPromoverALavado.length;
}

/**
 * 9. Entregar vehículo finalizado (Mueve de turnos_activos a historial_lavados de forma atómica)
 */
export async function entregarTurno(turno: TurnoActivo): Promise<void> {
  const batch = writeBatch(db);

  const turnoActivoRef = doc(db, COLECCION_TURNOS_ACTIVOS, turno.id);
  const historialRef = doc(db, COLECCION_HISTORIAL, turno.id);

  batch.set(historialRef, {
    patente: turno.patente,
    ...(turno.telefono ? { telefono: turno.telefono } : {}),
    estado: "listo" satisfies EstadoTurno,
    creadoEn: turno.creadoEn ?? serverTimestamp(),
    finalizadoEn: serverTimestamp(),
  });

  batch.delete(turnoActivoRef);

  await batch.commit();
}

/**
 * 10. Suscripción en tiempo real a la configuración global
 * (Semáforo Público, Tiempo Promedio de Lavado y Capacidad Simultánea)
 */
export function suscribirConfiguracionGlobal(
  callback: (config: ConfiguracionGlobal) => void,
  onError?: (error: Error) => void
): Unsubscribe {
  const docRef = doc(db, COLECCION_CONFIGURACION, DOC_CONFIG_GLOBAL);

  return onSnapshot(
    docRef,
    (docSnap) => {
      if (!docSnap.exists()) {
        callback(CONFIGURACION_POR_DEFECTO);
        return;
      }
      const data = docSnap.data();

      // Priorizar tiempo_promedio_lavado o minutos_promedio_por_auto (default: 35 min)
      const minutosPromedio =
        typeof data.tiempo_promedio_lavado === "number" &&
        data.tiempo_promedio_lavado > 0
          ? data.tiempo_promedio_lavado
          : typeof data.minutos_promedio_por_auto === "number" &&
            data.minutos_promedio_por_auto > 0
          ? data.minutos_promedio_por_auto
          : CONFIGURACION_POR_DEFECTO.minutos_promedio_por_auto;

      const capacidadSimultanea =
        typeof data.capacidad_simultanea === "number" &&
        data.capacidad_simultanea >= 1
          ? Math.floor(data.capacidad_simultanea)
          : CONFIGURACION_POR_DEFECTO.capacidad_simultanea;

      callback({
        semaforo_publico_activo:
          typeof data.semaforo_publico_activo === "boolean"
            ? data.semaforo_publico_activo
            : CONFIGURACION_POR_DEFECTO.semaforo_publico_activo,
        minutos_promedio_por_auto: minutosPromedio,
        capacidad_simultanea: capacidadSimultanea,
      });
    },
    (error) => {
      console.error("Error escuchando configuracion global:", error);
      onError?.(error);
    }
  );
}

/**
 * 11. Actualizar el interruptor de Semáforo Público desde el Header de /admin
 */
export async function actualizarSemaforoPublico(
  activo: boolean
): Promise<void> {
  const docRef = doc(db, COLECCION_CONFIGURACION, DOC_CONFIG_GLOBAL);
  await setDoc(
    docRef,
    {
      semaforo_publico_activo: activo,
    },
    { merge: true }
  );
}

/**
 * 12. Actualizar los parámetros del modelo de estimación (Tiempo promedio de lavado y Capacidad)
 */
export async function actualizarParametrosEstimacion(
  minutosPromedioLavado: number,
  capacidadSimultanea: number = CAPACIDAD_SIMULTANEA_DEFAULT
): Promise<void> {
  const docRef = doc(db, COLECCION_CONFIGURACION, DOC_CONFIG_GLOBAL);
  const tiempoLimpio = Math.max(1, Number(minutosPromedioLavado) || TIEMPO_PROMEDIO_LAVADO_DEFAULT);
  const capacidadLimpia = Math.max(1, Math.floor(Number(capacidadSimultanea) || CAPACIDAD_SIMULTANEA_DEFAULT));

  await setDoc(
    docRef,
    {
      minutos_promedio_por_auto: tiempoLimpio,
      tiempo_promedio_lavado: tiempoLimpio,
      capacidad_simultanea: capacidadLimpia,
    },
    { merge: true }
  );
}

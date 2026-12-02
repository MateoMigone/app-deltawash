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

// Firestore collection and document identifiers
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
 * Internal helper to fetch a FIFO-sorted snapshot of active tickets
 * when not provided by the caller.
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
 * 1. Create a new check-in ticket after scanning the QR code on /checkin.
 * Initial state: "pendiente_llave" (excluded from wait estimates until keys are handed over).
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
 * 2. Real-time subscription to all active tickets ordered FIFO by `creadoEn`.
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
      console.error("Error subscribing to turnos_activos:", error);
      onError?.(error);
    }
  );
}

/**
 * 3. Real-time subscription to a single ticket document by ID.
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
      console.error(`Error subscribing to ticket ${turnoId}:`, error);
      onError?.(error);
    }
  );
}

/**
 * 4. Confirm physical key handoff at the cashier desk:
 * - If bay capacity is available (< capacity washing and 0 waiting),
 *   the vehicle starts washing immediately ("lavado").
 * - Otherwise, it enters the FIFO waiting queue ("espera").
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

  // Normalize any queued vehicles first if bay capacity is unexpectedly free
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
 * 5. Manually transition a ticket state (e.g. Move to Washing).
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
 * 6. Mark a vehicle as "listo" (Wash completed):
 * - Marks the vehicle as ready for pickup, freeing its wash bay.
 * - Atomically promotes the first waiting vehicle (FIFO) to "lavado".
 * - Preserves the placeholder block for a future WhatsApp Webhook integration.
 */
export async function marcarTurnoListo(
  turno: TurnoActivo,
  turnosActuales?: TurnoActivo[],
  capacidad: number = CAPACIDAD_SIMULTANEA_DEFAULT
): Promise<void> {
  const lista = turnosActuales ?? (await obtenerTurnosActivosSnapshot());
  const ordenados = ordenarTurnosFIFO(lista);

  // Vehicles remaining in wash bays (excluding the one just completed)
  const restantesEnLavado = ordenados.filter(
    (t) => t.estado === "lavado" && t.id !== turno.id
  );
  const enEsperaFIFO = ordenados.filter(
    (t) => t.estado === "espera" && t.id !== turno.id
  );

  const espaciosLibres = Math.max(0, capacidad - restantesEnLavado.length);
  const promovidosALavado = enEsperaFIFO.slice(0, espaciosLibres);

  const batch = writeBatch(db);

  // 1. Mark current vehicle as ready
  const docRef = doc(db, COLECCION_TURNOS_ACTIVOS, turno.id);
  batch.update(docRef, {
    estado: "listo" satisfies EstadoTurno,
  });

  // 2. Automatically promote the next queued vehicle(s) in FIFO order to washing
  for (const siguiente of promovidosALavado) {
    batch.update(doc(db, COLECCION_TURNOS_ACTIVOS, siguiente.id), {
      estado: "lavado" satisfies EstadoTurno,
      iniciadoLavadoEn: serverTimestamp(),
    });
  }

  await batch.commit();

  // ============================================================================
  // FUTURE WHATSAPP API INTEGRATION (WEBHOOK)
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
  //     console.error("Failed to trigger WhatsApp notification webhook:", webhookError);
  //   }
  // }
  // ============================================================================
}

/**
 * 7. Cancel an active ticket (from "pendiente_llave", "espera", or "lavado"):
 * - Archives the record in `historial_lavados` with state "cancelado" and deletes it from `turnos_activos`.
 * - If a wash bay was freed while vehicles are waiting, automatically promotes the first queued vehicle (FIFO).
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

  // Promote the next FIFO vehicle if bay capacity was freed
  for (const siguiente of promovidosALavado) {
    batch.update(doc(db, COLECCION_TURNOS_ACTIVOS, siguiente.id), {
      estado: "lavado" satisfies EstadoTurno,
      iniciadoLavadoEn: serverTimestamp(),
    });
  }

  await batch.commit();
}

/**
 * 8. Normalize the Firestore queue whenever vehicles remain in "espera"
 * while wash bays are available.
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
 * 9. Deliver a completed vehicle (atomically moves ticket from `turnos_activos` to `historial_lavados`).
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
 * 10. Real-time subscription to global configuration
 * (public traffic-light toggle, average wash time, and concurrent bay capacity).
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

      // Prefer `tiempo_promedio_lavado` or fallback to `minutos_promedio_por_auto` (default: 35 min)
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
      console.error("Error subscribing to global configuration:", error);
      onError?.(error);
    }
  );
}

/**
 * 11. Toggle the public traffic-light indicator from the /admin header.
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
 * 12. Update wait-time estimation model parameters (average wash duration and concurrent capacity).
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

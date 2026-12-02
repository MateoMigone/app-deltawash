import { Timestamp } from "firebase/firestore";

export type EstadoTurno =
  | "pendiente_llave"
  | "espera"
  | "lavado"
  | "listo"
  | "cancelado";

export interface TurnoActivo {
  id: string;
  patente: string; // Uppercase license plate (e.g. "AB123CD" or "AA123BB")
  telefono?: string; // Optional WhatsApp contact number
  estado: EstadoTurno;
  creadoEn: Timestamp | null;
  iniciadoLavadoEn?: Timestamp | null;
}

export interface HistorialLavado extends TurnoActivo {
  finalizadoEn: Timestamp | null;
}

export interface ConfiguracionGlobal {
  semaforo_publico_activo: boolean;
  minutos_promedio_por_auto: number; // Average wash duration in minutes (default: 35 min)
  capacidad_simultanea: number; // Concurrent wash bay capacity (default: 4)
}

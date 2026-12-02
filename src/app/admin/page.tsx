"use client";

import React, { useEffect, useState } from "react";
import {
  onAuthStateChanged,
  signInWithEmailAndPassword,
  signOut,
  User,
} from "firebase/auth";
import {
  Car,
  KeyRound,
  Clock,
  Droplets,
  CheckCircle2,
  LogOut,
  Lock,
  Mail,
  Activity,
  SlidersHorizontal,
} from "lucide-react";
import { auth } from "@/lib/firebase";
import {
  suscribirTurnosActivos,
  suscribirConfiguracionGlobal,
  confirmarRecepcionLlave,
  cambiarEstadoTurno,
  marcarTurnoListo,
  cancelarTurno,
  entregarTurno,
  normalizarColaEnFirestore,
  actualizarSemaforoPublico,
  actualizarParametrosEstimacion,
  CONFIGURACION_POR_DEFECTO,
} from "@/services/lavaderoService";
import {
  calcularEstimacionGeneralLavadero,
  calcularEstimacionParaTurno,
  EstimacionTurnoIndividual,
  formatearMinutosDecimal,
  obtenerColaNormalizada,
} from "@/lib/estimacionEspera";
import { ConfiguracionGlobal, TurnoActivo } from "@/types/lavadero";
import { Input } from "@/components/ui/Input";
import { Button } from "@/components/ui/Button";
import { ToggleSwitch } from "@/components/ui/ToggleSwitch";
import { KanbanColumn } from "@/components/kanban/KanbanColumn";

export default function AdminKanbanPage() {
  // Firebase Authentication state
  const [usuario, setUsuario] = useState<User | null>(null);
  const [verificandoAuth, setVerificandoAuth] = useState(true);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [errorLogin, setErrorLogin] = useState("");
  const [iniciandoSesion, setIniciandoSesion] = useState(false);

  // Real-time Kanban board and global configuration state
  const [turnos, setTurnos] = useState<TurnoActivo[]>([]);
  const [config, setConfig] = useState<ConfiguracionGlobal>(
    CONFIGURACION_POR_DEFECTO
  );
  const [actualizandoSemaforo, setActualizandoSemaforo] = useState(false);

  // Editable model parameters (concurrent bay capacity & average wash time)
  const [tiempoPromedioInput, setTiempoPromedioInput] = useState<number>(
    CONFIGURACION_POR_DEFECTO.minutos_promedio_por_auto
  );
  const [capacidadInput, setCapacidadInput] = useState<number>(
    CONFIGURACION_POR_DEFECTO.capacidad_simultanea
  );
  const [guardandoParametros, setGuardandoParametros] = useState(false);

  // 1. Listen to Firebase Auth session state
  useEffect(() => {
    const unsubAuth = onAuthStateChanged(auth, (user) => {
      setUsuario(user);
      setVerificandoAuth(false);
    });
    return () => unsubAuth();
  }, []);

  // 2. Real-time Firestore subscriptions (onSnapshot) once authenticated
  useEffect(() => {
    if (!usuario) return;

    const unsubTurnos = suscribirTurnosActivos((data) => {
      setTurnos(data);
    });

    const unsubConfig = suscribirConfiguracionGlobal((data) => {
      setConfig(data);
      setTiempoPromedioInput(data.minutos_promedio_por_auto);
      setCapacidadInput(data.capacidad_simultanea);
    });

    return () => {
      unsubTurnos();
      unsubConfig();
    };
  }, [usuario]);

  // 3. Ensure no vehicles remain queued in "espera" while wash bays are available
  useEffect(() => {
    if (!usuario || turnos.length === 0) return;

    const { turnosParaPromoverALavado } = obtenerColaNormalizada(
      turnos,
      config.capacidad_simultanea
    );

    if (turnosParaPromoverALavado.length > 0) {
      normalizarColaEnFirestore(turnos, config.capacidad_simultanea).catch(
        (err) => console.error("Failed to normalize FIFO queue:", err)
      );
    }
  }, [usuario, turnos, config.capacidad_simultanea]);

  // Login handler
  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorLogin("");
    setIniciandoSesion(true);

    try {
      await signInWithEmailAndPassword(auth, email.trim(), password);
    } catch (err) {
      console.error("Authentication failed:", err);
      setErrorLogin("Credenciales inválidas. Verificá tu correo y contraseña.");
    } finally {
      setIniciandoSesion(false);
    }
  };

  // Logout handler
  const handleLogout = async () => {
    await signOut(auth);
  };

  // Header Toggle Switch handler (semaforo_publico_activo)
  const handleToggleSemaforo = async (nuevoValor: boolean) => {
    try {
      setActualizandoSemaforo(true);
      await actualizarSemaforoPublico(nuevoValor);
    } catch (err) {
      console.error("Failed to toggle public traffic light:", err);
    } finally {
      setActualizandoSemaforo(false);
    }
  };

  // Handler to persist changes to concurrent capacity and average wash time
  const handleGuardarParametros = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      setGuardandoParametros(true);
      await actualizarParametrosEstimacion(tiempoPromedioInput, capacidadInput);
    } catch (err) {
      console.error("Failed to update estimation parameters:", err);
    } finally {
      setGuardandoParametros(false);
    }
  };

  // Kanban column transition handlers (with automatic FIFO queue promotion)
  const handleConfirmarRecepcion = async (turno: TurnoActivo) => {
    await confirmarRecepcionLlave(
      turno.id,
      turnos,
      config.capacidad_simultanea
    );
  };

  const handlePasarALavado = async (turno: TurnoActivo) => {
    await cambiarEstadoTurno(turno.id, "lavado");
  };

  const handleMarcarListo = async (turno: TurnoActivo) => {
    await marcarTurnoListo(turno, turnos, config.capacidad_simultanea);
  };

  const handleCancelar = async (turno: TurnoActivo) => {
    await cancelarTurno(turno, turnos, config.capacidad_simultanea);
  };

  const handleEntregar = async (turno: TurnoActivo) => {
    await entregarTurno(turno);
  };

  // Initial loading view while resolving Firebase Auth state
  if (verificandoAuth) {
    return (
      <main className="min-h-screen bg-slate-950 text-slate-100 flex items-center justify-center">
        <div className="flex flex-col items-center gap-3">
          <div className="w-12 h-12 rounded-full border-4 border-blue-500 border-t-transparent animate-spin" />
          <p className="text-sm text-slate-400">Verificando acceso...</p>
        </div>
      </main>
    );
  }

  // Cashier login screen
  if (!usuario) {
    return (
      <main className="min-h-screen bg-slate-950 text-slate-100 flex items-center justify-center p-6">
        <div className="w-full max-w-md bg-slate-900 border border-slate-800 rounded-3xl p-8 shadow-2xl space-y-6">
          <div className="flex flex-col items-center text-center space-y-2">
            <div className="w-12 h-12 rounded-2xl bg-blue-600 flex items-center justify-center shadow-lg shadow-blue-600/30 mb-1">
              <Car className="w-6 h-6 text-white" />
            </div>
            <h1 className="text-2xl font-black tracking-tight text-white">
              DELTAWASH ADMIN
            </h1>
            <p className="text-sm text-slate-400">
              Acceso exclusivo para caja y gestión de fila
            </p>
          </div>

          <form onSubmit={handleLogin} className="space-y-4">
            <Input
              type="email"
              label="Correo electrónico"
              placeholder="caja@deltawash.com"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              leftIcon={<Mail className="w-4 h-4" />}
              required
            />

            <Input
              type="password"
              label="Contraseña"
              placeholder="••••••••"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              leftIcon={<Lock className="w-4 h-4" />}
              error={errorLogin}
              required
            />

            <div className="pt-2">
              <Button
                type="submit"
                variant="primary"
                size="lg"
                fullWidth
                isLoading={iniciandoSesion}
              >
                Ingresar al Tablero
              </Button>
            </div>
          </form>
        </div>
      </main>
    );
  }

  // Group active tickets by Kanban column (excluding cancelled)
  const pendientesLlave = turnos.filter((t) => t.estado === "pendiente_llave");
  const enEspera = turnos.filter((t) => t.estado === "espera");
  const enProceso = turnos.filter((t) => t.estado === "lavado");
  const listosParaRetirar = turnos.filter((t) => t.estado === "listo");

  // Overall wait estimate for the next arriving vehicle (concurrent capacity model)
  const estimacionGeneral = calcularEstimacionGeneralLavadero(
    turnos,
    config.capacidad_simultanea,
    config.minutos_promedio_por_auto
  );

  // Per-ticket estimates displayed inside each Kanban card
  const estimacionesPorTurno: Record<string, EstimacionTurnoIndividual> = {};
  for (const t of turnos) {
    estimacionesPorTurno[t.id] = calcularEstimacionParaTurno(
      t,
      turnos,
      config.capacidad_simultanea,
      config.minutos_promedio_por_auto
    );
  }

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 flex flex-col">
      {/* Top Header (Desktop-First) */}
      <header className="sticky top-0 z-20 bg-slate-900/95 backdrop-blur border-b border-slate-800 px-6 py-4 space-y-3">
        <div className="max-w-[1600px] mx-auto flex flex-wrap items-center justify-between gap-4">
          {/* Brand identity + live capacity and wait summary */}
          <div className="flex flex-wrap items-center gap-4">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl bg-blue-600 flex items-center justify-center shadow-md shadow-blue-600/30">
                <Car className="w-5 h-5 text-white" />
              </div>
              <div>
                <h1 className="text-lg font-black tracking-tight text-white leading-none">
                  DELTAWASH • CAJA
                </h1>
                <span className="text-xs text-slate-400">
                  Tablero Kanban en Tiempo Real (FIFO)
                </span>
              </div>
            </div>

            {/* Real-time estimation summary metrics */}
            <div className="flex flex-wrap items-center gap-2.5 bg-slate-800/70 border border-slate-700/70 px-3.5 py-2 rounded-xl text-xs">
              <Activity className="w-4 h-4 text-blue-400 shrink-0" />
              <span className="text-slate-300">
                En lavado:{" "}
                <strong className="text-white">
                  {estimacionGeneral.autosEnLavado}/
                  {estimacionGeneral.capacidad}
                </strong>
              </span>
              <span className="text-slate-600">•</span>
              <span className="text-slate-300">
                En cola:{" "}
                <strong className="text-amber-300">
                  {estimacionGeneral.autosEnCola}
                </strong>
              </span>
              <span className="text-slate-600">•</span>
              <span className="text-slate-300">
                Espera nuevo:{" "}
                <strong className="text-emerald-400">
                  {formatearMinutosDecimal(estimacionGeneral.esperaMinutos)} min
                </strong>
              </span>
              <span className="text-slate-600">•</span>
              <span className="text-slate-300">
                Total nuevo:{" "}
                <strong className="text-white">
                  {formatearMinutosDecimal(estimacionGeneral.totalMinutos)} min
                </strong>
              </span>
            </div>
          </div>

          {/* Public traffic-light Toggle Switch + Sign Out button */}
          <div className="flex items-center gap-5">
            <div className="bg-slate-950/80 border border-slate-800 px-4 py-2 rounded-2xl">
              <ToggleSwitch
                checked={config.semaforo_publico_activo}
                onChange={handleToggleSemaforo}
                disabled={actualizandoSemaforo}
                label="Semáforo Público"
                description={
                  config.semaforo_publico_activo
                    ? "Mostrando demora en /"
                    : 'Oculto ("Acercate al local")'
                }
              />
            </div>

            <Button
              variant="ghost"
              size="sm"
              leftIcon={<LogOut className="w-4 h-4" />}
              onClick={handleLogout}
            >
              Salir
            </Button>
          </div>
        </div>

        {/* Configurable model parameters bar (concurrent capacity & average wash time) */}
        <div className="max-w-[1600px] mx-auto pt-2 border-t border-slate-800/80 flex flex-wrap items-center justify-between gap-3 text-xs">
          <div className="flex items-center gap-2 text-slate-400">
            <SlidersHorizontal className="w-3.5 h-3.5 text-blue-400" />
            <span>
              Parámetros del modelo: liberación estimada cada{" "}
              <strong className="text-slate-200">
                {formatearMinutosDecimal(estimacionGeneral.intervaloLiberacion)}{" "}
                min
              </strong>{" "}
              ({estimacionGeneral.tiempoPromedioLavado} min /{" "}
              {estimacionGeneral.capacidad} puestos)
            </span>
          </div>

          <form
            onSubmit={handleGuardarParametros}
            className="flex flex-wrap items-center gap-3"
          >
            <label className="flex items-center gap-1.5 text-slate-300">
              <span>Capacidad simultánea:</span>
              <input
                type="number"
                min={1}
                max={20}
                value={capacidadInput}
                onChange={(e) => setCapacidadInput(Number(e.target.value))}
                suppressHydrationWarning
                className="w-16 bg-slate-950 border border-slate-700 rounded-lg px-2 py-1 text-center font-bold text-white focus:border-blue-500 focus:outline-none"
              />
            </label>

            <label className="flex items-center gap-1.5 text-slate-300">
              <span>Promedio lavado (min):</span>
              <input
                type="number"
                min={1}
                max={240}
                value={tiempoPromedioInput}
                onChange={(e) => setTiempoPromedioInput(Number(e.target.value))}
                suppressHydrationWarning
                className="w-16 bg-slate-950 border border-slate-700 rounded-lg px-2 py-1 text-center font-bold text-white focus:border-blue-500 focus:outline-none"
              />
            </label>

            <Button
              type="submit"
              variant="secondary"
              size="sm"
              isLoading={guardandoParametros}
            >
              Actualizar parámetros
            </Button>
          </form>
        </div>
      </header>

      {/* 4-Column Kanban Board */}
      <main className="flex-1 max-w-[1600px] w-full mx-auto p-6">
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-5 h-full">
          {/* Column 1: Pending Key */}
          <KanbanColumn
            titulo="Pendiente de Llave"
            subtitulo="Escaneó QR • No suma espera aún"
            colorAcento="amber"
            icono={<KeyRound className="w-5 h-5" />}
            turnos={pendientesLlave}
            estimacionesPorTurno={estimacionesPorTurno}
            emptyText="No hay autos pendientes de entregar llave"
            onConfirmarRecepcion={handleConfirmarRecepcion}
            onPasarALavado={handlePasarALavado}
            onMarcarListo={handleMarcarListo}
            onEntregar={handleEntregar}
            onCancelar={handleCancelar}
          />

          {/* Column 2: Waiting Queue */}
          <KanbanColumn
            titulo="En Espera"
            subtitulo="Llave en caja • Cola FIFO"
            colorAcento="blue"
            icono={<Clock className="w-5 h-5" />}
            turnos={enEspera}
            estimacionesPorTurno={estimacionesPorTurno}
            emptyText="No hay vehículos en fila de espera"
            onConfirmarRecepcion={handleConfirmarRecepcion}
            onPasarALavado={handlePasarALavado}
            onMarcarListo={handleMarcarListo}
            onEntregar={handleEntregar}
            onCancelar={handleCancelar}
          />

          {/* Column 3: In Progress (Washing) */}
          <KanbanColumn
            titulo="En Proceso"
            subtitulo={`Autos en pista (${enProceso.length}/${config.capacidad_simultanea} puestos)`}
            colorAcento="sky"
            icono={<Droplets className="w-5 h-5" />}
            turnos={enProceso}
            estimacionesPorTurno={estimacionesPorTurno}
            emptyText="Ningún auto en pista de lavado"
            onConfirmarRecepcion={handleConfirmarRecepcion}
            onPasarALavado={handlePasarALavado}
            onMarcarListo={handleMarcarListo}
            onEntregar={handleEntregar}
            onCancelar={handleCancelar}
          />

          {/* Column 4: Ready for Pickup */}
          <KanbanColumn
            titulo="Listos para Retirar"
            subtitulo="Lavado finalizado • Esperando retiro"
            colorAcento="neonGreen"
            icono={<CheckCircle2 className="w-5 h-5" />}
            turnos={listosParaRetirar}
            estimacionesPorTurno={estimacionesPorTurno}
            emptyText="No hay autos pendientes de entrega"
            onConfirmarRecepcion={handleConfirmarRecepcion}
            onPasarALavado={handlePasarALavado}
            onMarcarListo={handleMarcarListo}
            onEntregar={handleEntregar}
          />
        </div>
      </main>
    </div>
  );
}

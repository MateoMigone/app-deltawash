"use client";

import React, { useEffect, useState } from "react";
import { Car, Clock, Sparkles, MapPin, Droplets, Users } from "lucide-react";
import {
  suscribirTurnosActivos,
  suscribirConfiguracionGlobal,
  CONFIGURACION_POR_DEFECTO,
} from "@/services/lavaderoService";
import {
  calcularEstimacionGeneralLavadero,
  formatearMinutosDecimal,
} from "@/lib/estimacionEspera";
import { ConfiguracionGlobal, TurnoActivo } from "@/types/lavadero";
import { TurnoActivoBanner } from "@/components/ui/TurnoActivoBanner";

export default function SemaforoPublicoPage() {
  const [turnos, setTurnos] = useState<TurnoActivo[]>([]);
  const [config, setConfig] = useState<ConfiguracionGlobal>(
    CONFIGURACION_POR_DEFECTO
  );
  const [cargando, setCargando] = useState(true);

  useEffect(() => {
    let turnosCargados = false;
    let configCargada = false;

    const verificarCarga = () => {
      if (turnosCargados && configCargada) {
        setCargando(false);
      }
    };

    const unsubTurnos = suscribirTurnosActivos(
      (data) => {
        setTurnos(data);
        turnosCargados = true;
        verificarCarga();
      },
      () => {
        turnosCargados = true;
        verificarCarga();
      }
    );

    const unsubConfig = suscribirConfiguracionGlobal(
      (data) => {
        setConfig(data);
        configCargada = true;
        verificarCarga();
      },
      () => {
        configCargada = true;
        verificarCarga();
      }
    );

    return () => {
      unsubTurnos();
      unsubConfig();
    };
  }, []);

  // Cálculo centralizado basado en capacidad simultánea (4) y liberación progresiva (35 / 4 = 8,75 min)
  // Excluye "pendiente_llave", "listo" y "cancelado"
  const estimacion = calcularEstimacionGeneralLavadero(
    turnos,
    config.capacidad_simultanea,
    config.minutos_promedio_por_auto
  );

  // Determinación de color del semáforo según tiempo de espera para iniciar lavado:
  // Verde: < 20 min | Amarillo: 20-45 min | Rojo: > 45 min
  const obtenerEstiloSemaforo = (minutosEspera: number) => {
    if (minutosEspera < 20) {
      return {
        colorNombre:
          minutosEspera === 0
            ? "Ingreso inmediato a pista"
            : "Baja demora de espera",
        bgCircle: "bg-emerald-500",
        glow: "shadow-[0_0_80px_rgba(16,185,129,0.55)]",
        ring: "ring-emerald-400/30",
        badge: "bg-emerald-500/15 text-emerald-300 border-emerald-500/30",
      };
    }
    if (minutosEspera <= 45) {
      return {
        colorNombre: "Demanda moderada",
        bgCircle: "bg-amber-400",
        glow: "shadow-[0_0_80px_rgba(251,191,36,0.55)]",
        ring: "ring-amber-400/30",
        badge: "bg-amber-500/15 text-amber-300 border-amber-500/30",
      };
    }
    return {
      colorNombre: "Alta demanda",
      bgCircle: "bg-rose-500",
      glow: "shadow-[0_0_80px_rgba(244,63,94,0.55)]",
      ring: "ring-rose-500/30",
      badge: "bg-rose-500/15 text-rose-300 border-rose-500/30",
    };
  };

  const estiloSemaforo = obtenerEstiloSemaforo(estimacion.esperaMinutos);

  return (
    <main className="min-h-screen bg-slate-950 text-slate-100 flex flex-col justify-between px-6 py-10 max-w-md mx-auto w-full">
      {/* Cabecera de marca */}
      <div className="space-y-4">
        <header className="flex items-center justify-center gap-2.5 pt-2">
          <div className="w-10 h-10 rounded-xl bg-blue-600 flex items-center justify-center shadow-lg shadow-blue-600/30">
            <Car className="w-6 h-6 text-white" />
          </div>
          <div className="text-left">
            <span className="text-xl font-black tracking-tight text-white block leading-none">
              DELTAWASH
            </span>
            <span className="text-xs text-slate-400 font-medium">
              Estado del lavadero en vivo
            </span>
          </div>
        </header>

        {/* Recuperación de turno activo si el cliente cerró la pestaña por error */}
        <TurnoActivoBanner />
      </div>

      {/* Cuerpo central: Semáforo Público */}
      <section className="my-auto py-8 flex flex-col items-center text-center">
        {cargando ? (
          <div className="flex flex-col items-center gap-4 py-12">
            <div className="w-44 h-44 rounded-full bg-slate-900 border border-slate-800 animate-pulse" />
            <p className="text-sm text-slate-400 animate-pulse">
              Consultando estado en tiempo real...
            </p>
          </div>
        ) : config.semaforo_publico_activo ? (
          <div className="flex flex-col items-center w-full space-y-7">
            {/* Indicador gigante del semáforo (Muestra la espera para iniciar lavado) */}
            <div className="relative flex items-center justify-center">
              <div
                className={`w-48 h-48 sm:w-56 sm:h-56 rounded-full ${estiloSemaforo.bgCircle} ${estiloSemaforo.glow} ring-8 ${estiloSemaforo.ring} flex flex-col items-center justify-center transition-all duration-500 px-4`}
              >
                <Clock className="w-9 h-9 text-slate-950/80 mb-1 stroke-[2.5]" />
                <span className="text-5xl sm:text-6xl font-black text-slate-950 tracking-tight leading-none">
                  {estimacion.esperaMinutosRedondeado}
                </span>
                <span className="text-xs font-extrabold uppercase tracking-widest text-slate-950/80 mt-1.5">
                  min de espera
                </span>
                {!Number.isInteger(estimacion.esperaMinutos) && (
                  <span className="text-[11px] font-bold text-slate-950/75 mt-0.5">
                    ({formatearMinutosDecimal(estimacion.esperaMinutos)} min)
                  </span>
                )}
              </div>
            </div>

            {/* Etiqueta y textos diferenciados: Espera vs Tiempo Total */}
            <div className="space-y-3 w-full">
              <span
                className={`inline-flex items-center gap-1.5 px-3.5 py-1 rounded-full text-xs font-semibold border ${estiloSemaforo.badge}`}
              >
                <span className="w-2 h-2 rounded-full bg-current animate-ping" />
                {estiloSemaforo.colorNombre}
              </span>

              <h1 className="text-2xl sm:text-3xl font-extrabold text-white tracking-tight">
                {estimacion.esperaMinutos === 0
                  ? "¡Hay lugar disponible ahora!"
                  : `Demora estimada: ~${estimacion.esperaMinutosRedondeado} minutos`}
              </h1>

              {/* Desglose claro: Tiempo de Espera vs Tiempo Total (Sección 10) */}
              <div className="grid grid-cols-2 gap-3 pt-2 text-left">
                <div className="bg-slate-900/90 border border-slate-800 rounded-2xl p-3.5 space-y-1">
                  <span className="text-[11px] font-bold uppercase tracking-wider text-slate-400 block">
                    Espera para iniciar
                  </span>
                  <div className="text-xl font-black text-white">
                    {estimacion.esperaMinutos === 0
                      ? "0 min"
                      : `~${estimacion.esperaMinutosRedondeado} min`}
                  </div>
                  <span className="text-[11px] text-slate-400 block">
                    Exacto: {formatearMinutosDecimal(estimacion.esperaMinutos)}{" "}
                    min
                  </span>
                </div>

                <div className="bg-slate-900/90 border border-slate-800 rounded-2xl p-3.5 space-y-1">
                  <span className="text-[11px] font-bold uppercase tracking-wider text-blue-400 block">
                    Tiempo total c/lavado
                  </span>
                  <div className="text-xl font-black text-white">
                    ~{estimacion.totalMinutosRedondeado} min
                  </div>
                  <span className="text-[11px] text-slate-400 block">
                    Exacto: {formatearMinutosDecimal(estimacion.totalMinutos)}{" "}
                    min
                  </span>
                </div>
              </div>

              {/* Estado de ocupación actual (Vehículos en lavado y en espera - Sección 10) */}
              <div className="grid grid-cols-2 gap-3 text-left">
                <div className="bg-slate-900/50 border border-slate-800/80 rounded-xl px-3.5 py-2.5 flex items-center gap-2.5">
                  <Droplets className="w-4 h-4 text-sky-400 shrink-0" />
                  <div>
                    <span className="text-[11px] text-slate-400 block leading-none">
                      En lavado
                    </span>
                    <span className="text-sm font-bold text-white">
                      {estimacion.autosEnLavado} / {estimacion.capacidad} puestos
                    </span>
                  </div>
                </div>

                <div className="bg-slate-900/50 border border-slate-800/80 rounded-xl px-3.5 py-2.5 flex items-center gap-2.5">
                  <Users className="w-4 h-4 text-amber-400 shrink-0" />
                  <div>
                    <span className="text-[11px] text-slate-400 block leading-none">
                      En fila de espera
                    </span>
                    <span className="text-sm font-bold text-white">
                      {estimacion.autosEnCola}{" "}
                      {estimacion.autosEnCola === 1 ? "vehículo" : "vehículos"}
                    </span>
                  </div>
                </div>
              </div>

              <p className="text-xs text-slate-400 max-w-xs mx-auto leading-relaxed pt-1">
                Estimación orientativa basada en {estimacion.capacidad} puestos
                simultáneos y {estimacion.tiempoPromedioLavado} min promedio de
                lavado (liberación cada{" "}
                {formatearMinutosDecimal(estimacion.intervaloLiberacion)} min).
              </p>
            </div>
          </div>
        ) : (
          /* Estado cuando semaforo_publico_activo es false */
          <div className="bg-slate-900/90 border border-slate-800 rounded-3xl p-8 w-full space-y-5 shadow-xl">
            <div className="w-20 h-20 rounded-full bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center mx-auto">
              <Sparkles className="w-10 h-10 text-emerald-400" />
            </div>

            <div className="space-y-2">
              <span className="inline-flex items-center gap-2 px-3 py-1 rounded-full text-xs font-semibold bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse" />
                En vivo
              </span>

              <h1 className="text-2xl sm:text-3xl font-extrabold text-white tracking-tight pt-1">
                Abierto - Acercate a nuestro local
              </h1>

              <p className="text-sm text-slate-400 leading-relaxed">
                Te esperamos por orden de llegada. Al estacionar en la recepción
                podrás escanear el código QR para seguir tu lavado desde el
                celular.
              </p>
            </div>
          </div>
        )}
      </section>

      {/* Pie informativo (Sin ningún botón para anotarse desde aquí) */}
      <footer className="text-center space-y-2 border-t border-slate-900 pt-6">
        <div className="inline-flex items-center gap-1.5 text-xs text-slate-400">
          <MapPin className="w-3.5 h-3.5 text-blue-400 shrink-0" />
          <span>Atención espontánea por orden de llegada en el local</span>
        </div>
      </footer>
    </main>
  );
}

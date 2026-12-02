import { describe, it, expect } from "vitest";
import type { Timestamp } from "firebase/firestore";
import {
  calcularEspera,
  calcularEstimacionGeneralLavadero,
  calcularEstimacionParaTurno,
  obtenerColaNormalizada,
  CAPACIDAD_SIMULTANEA_DEFAULT,
  TIEMPO_PROMEDIO_LAVADO_DEFAULT,
} from "@/lib/waitEstimation";
import type { EstadoTurno, TurnoActivo } from "@/types/carWash";

function createMockTurn(
  id: string,
  estado: EstadoTurno,
  msOffset: number
): TurnoActivo {
  const createdAt = {
    toMillis: () => 1700000000000 + msOffset,
    toDate: () => new Date(1700000000000 + msOffset),
  } as unknown as Timestamp;

  return {
    id,
    patente: `AA${id}BB`,
    estado,
    creadoEn: createdAt,
  };
}

describe("Wait-time estimation model (concurrent capacity & progressive release)", () => {
  it("uses default initial parameters (capacity=4, washTime=35 min, interval=8.75 min)", () => {
    expect(CAPACIDAD_SIMULTANEA_DEFAULT).toBe(4);
    expect(TIEMPO_PROMEDIO_LAVADO_DEFAULT).toBe(35);

    const res = calcularEspera({ autosEnLavado: 0, autosEnCola: 0 });
    expect(res.intervaloLiberacion).toBe(8.75);
  });

  it("returns 0 min wait and 35 min total when empty or with 1, 2, or 3 cars washing", () => {
    for (const autosEnLavado of [0, 1, 2, 3]) {
      const res = calcularEspera({ autosEnLavado, autosEnCola: 0 });
      expect(res.esperaMinutos).toBe(0);
      expect(res.totalMinutos).toBe(35);
      expect(res.hayCapacidadDisponible).toBe(true);
    }
  });

  it("calculates start wait and total time accurately with 4 cars washing and 0 to 7 queued", () => {
    const expectedCases = [
      { cola: 0, espera: 8.75, total: 43.75 },
      { cola: 1, espera: 17.5, total: 52.5 },
      { cola: 2, espera: 26.25, total: 61.25 },
      { cola: 3, espera: 35, total: 70 },
      { cola: 4, espera: 43.75, total: 78.75 },
      { cola: 5, espera: 52.5, total: 87.5 },
      { cola: 6, espera: 61.25, total: 96.25 },
      { cola: 7, espera: 70, total: 105 },
    ];

    for (const testCase of expectedCases) {
      const res = calcularEspera({
        autosEnLavado: 4,
        autosEnCola: testCase.cola,
      });
      expect(res.esperaMinutos).toBe(testCase.espera);
      expect(res.totalMinutos).toBe(testCase.total);
      expect(res.hayCapacidadDisponible).toBe(false);
    }
  });

  it("excludes 'listo', 'pendiente_llave', and 'cancelado' vehicles from workload calculation", () => {
    const turnos = [
      createMockTurn("1", "lavado", 1000),
      createMockTurn("2", "lavado", 2000),
      createMockTurn("3", "listo", 3000),
      createMockTurn("4", "cancelado", 4000),
      createMockTurn("5", "pendiente_llave", 5000),
    ];

    const res = calcularEstimacionGeneralLavadero(turnos, 4, 35);
    expect(res.autosEnLavado).toBe(2);
    expect(res.autosEnCola).toBe(0);
    expect(res.esperaMinutos).toBe(0);
    expect(res.totalMinutos).toBe(35);
  });

  it("promotes the first queued vehicle (FIFO) to washing and recalculates estimates when a wash finishes", () => {
    const turnos = [
      createMockTurn("1", "lavado", 1000),
      createMockTurn("2", "lavado", 2000),
      createMockTurn("3", "lavado", 3000),
      createMockTurn("4", "lavado", 4000),
      createMockTurn("5", "espera", 5000),
      createMockTurn("6", "espera", 6000),
    ];

    // Before T1 finishes
    expect(
      calcularEstimacionParaTurno(turnos[4], turnos, 4, 35).esperaMinutos
    ).toBe(8.75);
    expect(
      calcularEstimacionParaTurno(turnos[5], turnos, 4, 35).esperaMinutos
    ).toBe(17.5);

    // T1 finishes washing
    turnos[0].estado = "listo";
    const normalized = obtenerColaNormalizada(turnos, 4);
    expect(normalized.turnosParaPromoverALavado).toHaveLength(1);
    expect(normalized.turnosParaPromoverALavado[0].id).toBe("5");

    // Apply promotion to washing state
    turnos[4].estado = "lavado";

    const estT5 = calcularEstimacionParaTurno(turnos[4], turnos, 4, 35);
    const estT6 = calcularEstimacionParaTurno(turnos[5], turnos, 4, 35);
    expect(estT5.estadoEfectivo).toBe("lavado");
    expect(estT5.esperaMinutos).toBe(0);
    expect(estT6.posicionEnCola).toBe(1);
    expect(estT6.esperaMinutos).toBe(8.75);
    expect(estT6.totalMinutos).toBe(43.75);
  });

  it("updates remaining queue positions and wait estimates when a queued vehicle is cancelled", () => {
    let turnos = [
      createMockTurn("1", "lavado", 1000),
      createMockTurn("2", "lavado", 2000),
      createMockTurn("3", "lavado", 3000),
      createMockTurn("4", "lavado", 4000),
      createMockTurn("5", "espera", 5000),
      createMockTurn("6", "espera", 6000),
    ];

    turnos = turnos.filter((t) => t.id !== "5");

    const turno6 = turnos.find((t) => t.id === "6")!;
    const estT6 = calcularEstimacionParaTurno(turno6, turnos, 4, 35);
    expect(estT6.posicionEnCola).toBe(1);
    expect(estT6.vehiculosEsperandoAntes).toBe(0);
    expect(estT6.esperaMinutos).toBe(8.75);
    expect(estT6.totalMinutos).toBe(43.75);
  });

  it("frees bay capacity and promotes the first queued vehicle (FIFO) when a washing vehicle is cancelled", () => {
    const turnos = [
      createMockTurn("1", "lavado", 1000),
      createMockTurn("2", "lavado", 2000),
      createMockTurn("3", "lavado", 3000),
      createMockTurn("4", "lavado", 4000),
      createMockTurn("5", "espera", 5000),
      createMockTurn("6", "espera", 6000),
    ];

    turnos[1].estado = "cancelado";

    const norm = obtenerColaNormalizada(turnos, 4);
    expect(norm.turnosParaPromoverALavado).toHaveLength(1);
    expect(norm.turnosParaPromoverALavado[0].id).toBe("5");

    const estT5 = calcularEstimacionParaTurno(turnos[4], turnos, 4, 35);
    const estT6 = calcularEstimacionParaTurno(turnos[5], turnos, 4, 35);
    expect(estT5.estadoEfectivo).toBe("lavado");
    expect(estT5.esperaMinutos).toBe(0);
    expect(estT6.posicionEnCola).toBe(1);
    expect(estT6.esperaMinutos).toBe(8.75);
  });

  it("recalculates estimates dynamically when average wash time or bay capacity changes", () => {
    const turnos = [
      createMockTurn("1", "lavado", 1000),
      createMockTurn("2", "lavado", 2000),
      createMockTurn("3", "lavado", 3000),
      createMockTurn("4", "lavado", 4000),
      createMockTurn("5", "espera", 5000),
    ];

    // 40 min average with 4 bays -> 10 min release interval
    const resGeneral = calcularEstimacionGeneralLavadero(turnos, 4, 40);
    expect(resGeneral.intervaloLiberacion).toBe(10);
    expect(resGeneral.esperaMinutos).toBe(20);
    expect(resGeneral.totalMinutos).toBe(60);

    const estT5 = calcularEstimacionParaTurno(turnos[4], turnos, 4, 40);
    expect(estT5.esperaMinutos).toBe(10);
    expect(estT5.totalMinutos).toBe(50);
  });
});

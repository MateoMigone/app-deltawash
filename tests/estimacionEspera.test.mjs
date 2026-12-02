import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  calcularEspera,
  calcularEstimacionGeneralLavadero,
  calcularEstimacionParaTurno,
  obtenerColaNormalizada,
  CAPACIDAD_SIMULTANEA_DEFAULT,
  TIEMPO_PROMEDIO_LAVADO_DEFAULT,
} from "../src/lib/estimacionEspera.ts";

function createMockTurn(id, estado, msOffset) {
  return {
    id,
    patente: `AA${id}BB`,
    estado,
    creadoEn: {
      toMillis: () => 1700000000000 + msOffset,
    },
  };
}

describe("Wait-time estimation model (concurrent capacity & progressive release)", () => {
  it("uses default initial parameters (capacity=4, washTime=35 min, interval=8.75 min)", () => {
    assert.equal(CAPACIDAD_SIMULTANEA_DEFAULT, 4);
    assert.equal(TIEMPO_PROMEDIO_LAVADO_DEFAULT, 35);
    const res = calcularEspera({ autosEnLavado: 0, autosEnCola: 0 });
    assert.equal(res.intervaloLiberacion, 8.75);
  });

  it("returns 0 min wait and 35 min total when empty or with 1, 2, or 3 cars washing", () => {
    for (const autosEnLavado of [0, 1, 2, 3]) {
      const res = calcularEspera({ autosEnLavado, autosEnCola: 0 });
      assert.equal(res.esperaMinutos, 0);
      assert.equal(res.totalMinutos, 35);
      assert.equal(res.hayCapacidadDisponible, true);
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
      const res = calcularEspera({ autosEnLavado: 4, autosEnCola: testCase.cola });
      assert.equal(res.esperaMinutos, testCase.espera);
      assert.equal(res.totalMinutos, testCase.total);
      assert.equal(res.hayCapacidadDisponible, false);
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
    assert.equal(res.autosEnLavado, 2);
    assert.equal(res.autosEnCola, 0);
    assert.equal(res.esperaMinutos, 0);
    assert.equal(res.totalMinutos, 35);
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
    assert.equal(
      calcularEstimacionParaTurno(turnos[4], turnos, 4, 35).esperaMinutos,
      8.75
    );
    assert.equal(
      calcularEstimacionParaTurno(turnos[5], turnos, 4, 35).esperaMinutos,
      17.5
    );

    // T1 finishes washing
    turnos[0].estado = "listo";
    const normalized = obtenerColaNormalizada(turnos, 4);
    assert.equal(normalized.turnosParaPromoverALavado.length, 1);
    assert.equal(normalized.turnosParaPromoverALavado[0].id, "5");

    // Apply promotion to washing state
    turnos[4].estado = "lavado";

    const estT5 = calcularEstimacionParaTurno(turnos[4], turnos, 4, 35);
    const estT6 = calcularEstimacionParaTurno(turnos[5], turnos, 4, 35);
    assert.equal(estT5.estadoEfectivo, "lavado");
    assert.equal(estT5.esperaMinutos, 0);
    assert.equal(estT6.posicionEnCola, 1);
    assert.equal(estT6.esperaMinutos, 8.75);
    assert.equal(estT6.totalMinutos, 43.75);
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

    const turno6 = turnos.find((t) => t.id === "6");
    const estT6 = calcularEstimacionParaTurno(turno6, turnos, 4, 35);
    assert.equal(estT6.posicionEnCola, 1);
    assert.equal(estT6.vehiculosEsperandoAntes, 0);
    assert.equal(estT6.esperaMinutos, 8.75);
    assert.equal(estT6.totalMinutos, 43.75);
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
    assert.equal(norm.turnosParaPromoverALavado.length, 1);
    assert.equal(norm.turnosParaPromoverALavado[0].id, "5");

    const estT5 = calcularEstimacionParaTurno(turnos[4], turnos, 4, 35);
    const estT6 = calcularEstimacionParaTurno(turnos[5], turnos, 4, 35);
    assert.equal(estT5.estadoEfectivo, "lavado");
    assert.equal(estT5.esperaMinutos, 0);
    assert.equal(estT6.posicionEnCola, 1);
    assert.equal(estT6.esperaMinutos, 8.75);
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
    assert.equal(resGeneral.intervaloLiberacion, 10);
    assert.equal(resGeneral.esperaMinutos, 20);
    assert.equal(resGeneral.totalMinutos, 60);

    const estT5 = calcularEstimacionParaTurno(turnos[4], turnos, 4, 40);
    assert.equal(estT5.esperaMinutos, 10);
    assert.equal(estT5.totalMinutos, 50);
  });
});

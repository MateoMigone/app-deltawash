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

function crearTurnoMock(id, estado, msOffset) {
  return {
    id,
    patente: `AA${id}BB`,
    estado,
    creadoEn: {
      toMillis: () => 1700000000000 + msOffset,
    },
  };
}

describe("Modelo de estimación de espera (capacidad simultánea y liberación progresiva)", () => {
  it("usa los parámetros iniciales por defecto (capacidad=4, lavado=35 min, intervalo=8.75 min)", () => {
    assert.equal(CAPACIDAD_SIMULTANEA_DEFAULT, 4);
    assert.equal(TIEMPO_PROMEDIO_LAVADO_DEFAULT, 35);
    const res = calcularEspera({ autosEnLavado: 0, autosEnCola: 0 });
    assert.equal(res.intervaloLiberacion, 8.75);
  });

  it("retorna 0 min de espera y 35 min total cuando el lavadero está vacío o con 1, 2 o 3 autos lavándose", () => {
    for (const autosEnLavado of [0, 1, 2, 3]) {
      const res = calcularEspera({ autosEnLavado, autosEnCola: 0 });
      assert.equal(res.esperaMinutos, 0);
      assert.equal(res.totalMinutos, 35);
      assert.equal(res.hayCapacidadDisponible, true);
    }
  });

  it("calcula correctamente la espera y el total con 4 autos lavándose y 0 a 7 vehículos en cola", () => {
    const casosEsperados = [
      { cola: 0, espera: 8.75, total: 43.75 },
      { cola: 1, espera: 17.5, total: 52.5 },
      { cola: 2, espera: 26.25, total: 61.25 },
      { cola: 3, espera: 35, total: 70 },
      { cola: 4, espera: 43.75, total: 78.75 },
      { cola: 5, espera: 52.5, total: 87.5 },
      { cola: 6, espera: 61.25, total: 96.25 },
      { cola: 7, espera: 70, total: 105 },
    ];

    for (const caso of casosEsperados) {
      const res = calcularEspera({ autosEnLavado: 4, autosEnCola: caso.cola });
      assert.equal(res.esperaMinutos, caso.espera);
      assert.equal(res.totalMinutos, caso.total);
      assert.equal(res.hayCapacidadDisponible, false);
    }
  });

  it("excluye vehículos en estado 'listo', 'pendiente_llave' y 'cancelado' del cálculo de carga", () => {
    const turnos = [
      crearTurnoMock("1", "lavado", 1000),
      crearTurnoMock("2", "lavado", 2000),
      crearTurnoMock("3", "listo", 3000),
      crearTurnoMock("4", "cancelado", 4000),
      crearTurnoMock("5", "pendiente_llave", 5000),
    ];

    const res = calcularEstimacionGeneralLavadero(turnos, 4, 35);
    assert.equal(res.autosEnLavado, 2);
    assert.equal(res.autosEnCola, 0);
    assert.equal(res.esperaMinutos, 0);
    assert.equal(res.totalMinutos, 35);
  });

  it("al finalizar un auto con cola pendiente, promueve al primero en espera (FIFO) y recalcula el resto", () => {
    const turnos = [
      crearTurnoMock("1", "lavado", 1000),
      crearTurnoMock("2", "lavado", 2000),
      crearTurnoMock("3", "lavado", 3000),
      crearTurnoMock("4", "lavado", 4000),
      crearTurnoMock("5", "espera", 5000),
      crearTurnoMock("6", "espera", 6000),
    ];

    // Antes de finalizar T1
    assert.equal(
      calcularEstimacionParaTurno(turnos[4], turnos, 4, 35).esperaMinutos,
      8.75
    );
    assert.equal(
      calcularEstimacionParaTurno(turnos[5], turnos, 4, 35).esperaMinutos,
      17.5
    );

    // Finaliza T1
    turnos[0].estado = "listo";
    const normalizacion = obtenerColaNormalizada(turnos, 4);
    assert.equal(normalizacion.turnosParaPromoverALavado.length, 1);
    assert.equal(normalizacion.turnosParaPromoverALavado[0].id, "5");

    // Se aplica la promoción en estado
    turnos[4].estado = "lavado";

    const estT5 = calcularEstimacionParaTurno(turnos[4], turnos, 4, 35);
    const estT6 = calcularEstimacionParaTurno(turnos[5], turnos, 4, 35);
    assert.equal(estT5.estadoEfectivo, "lavado");
    assert.equal(estT5.esperaMinutos, 0);
    assert.equal(estT6.posicionEnCola, 1);
    assert.equal(estT6.esperaMinutos, 8.75);
    assert.equal(estT6.totalMinutos, 43.75);
  });

  it("al cancelar un auto en espera, actualiza posiciones y estimaciones de los restantes", () => {
    let turnos = [
      crearTurnoMock("1", "lavado", 1000),
      crearTurnoMock("2", "lavado", 2000),
      crearTurnoMock("3", "lavado", 3000),
      crearTurnoMock("4", "lavado", 4000),
      crearTurnoMock("5", "espera", 5000),
      crearTurnoMock("6", "espera", 6000),
    ];

    turnos = turnos.filter((t) => t.id !== "5");

    const turno6 = turnos.find((t) => t.id === "6");
    const estT6 = calcularEstimacionParaTurno(turno6, turnos, 4, 35);
    assert.equal(estT6.posicionEnCola, 1);
    assert.equal(estT6.vehiculosEsperandoAntes, 0);
    assert.equal(estT6.esperaMinutos, 8.75);
    assert.equal(estT6.totalMinutos, 43.75);
  });

  it("al cancelar un auto en lavado, libera capacidad y promueve al primero de la cola FIFO", () => {
    const turnos = [
      crearTurnoMock("1", "lavado", 1000),
      crearTurnoMock("2", "lavado", 2000),
      crearTurnoMock("3", "lavado", 3000),
      crearTurnoMock("4", "lavado", 4000),
      crearTurnoMock("5", "espera", 5000),
      crearTurnoMock("6", "espera", 6000),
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

  it("recalcula las estimaciones al modificar el tiempo promedio de lavado o la capacidad", () => {
    const turnos = [
      crearTurnoMock("1", "lavado", 1000),
      crearTurnoMock("2", "lavado", 2000),
      crearTurnoMock("3", "lavado", 3000),
      crearTurnoMock("4", "lavado", 4000),
      crearTurnoMock("5", "espera", 5000),
    ];

    // Promedio de 40 min con 4 puestos -> intervalo = 10 min
    const resGeneral = calcularEstimacionGeneralLavadero(turnos, 4, 40);
    assert.equal(resGeneral.intervaloLiberacion, 10);
    assert.equal(resGeneral.esperaMinutos, 20);
    assert.equal(resGeneral.totalMinutos, 60);

    const estT5 = calcularEstimacionParaTurno(turnos[4], turnos, 4, 40);
    assert.equal(estT5.esperaMinutos, 10);
    assert.equal(estT5.totalMinutos, 50);
  });
});

import React from "react";
import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { KanbanCard } from "@/components/kanban/KanbanCard";
import type { TurnoActivo } from "@/types/carWash";
import type { EstimacionTurnoIndividual } from "@/lib/waitEstimation";

function createBaseHandlers() {
  return {
    onConfirmarRecepcion: vi.fn().mockResolvedValue(undefined),
    onPasarALavado: vi.fn().mockResolvedValue(undefined),
    onMarcarListo: vi.fn().mockResolvedValue(undefined),
    onEntregar: vi.fn().mockResolvedValue(undefined),
    onCancelar: vi.fn().mockResolvedValue(undefined),
  };
}

const mockEstimate: EstimacionTurnoIndividual = {
  turnoId: "ticket-1",
  estadoEfectivo: "espera",
  participaEnCalculo: true,
  vehiculosEsperandoAntes: 1,
  posicionEnCola: 2,
  autosEnLavado: 4,
  autosEnCola: 2,
  capacidad: 4,
  tiempoPromedioLavado: 35,
  intervaloLiberacion: 8.75,
  esperaMinutos: 17.5,
  lavadoMinutos: 35,
  totalMinutos: 52.5,
  esperaMinutosRedondeado: 18,
  totalMinutosRedondeado: 53,
  hayCapacidadDisponible: false,
};

describe("KanbanCard component", () => {
  it("renders license plate, queue position, wait/total estimates, and phone number", () => {
    const turno: TurnoActivo = {
      id: "ticket-1",
      patente: "AB123CD",
      telefono: "11 5555 1234",
      estado: "espera",
      creadoEn: null,
    };

    render(
      <KanbanCard
        turno={turno}
        estimacion={mockEstimate}
        {...createBaseHandlers()}
      />
    );

    expect(screen.getByText("AB123CD")).toBeInTheDocument();
    expect(screen.getByText("Cola #2")).toBeInTheDocument();
    expect(screen.getByText("11 5555 1234")).toBeInTheDocument();
    expect(screen.getByText(/~18 min \(17,5m\)/)).toBeInTheDocument();
    expect(screen.getByText(/~53 min \(52,5m\)/)).toBeInTheDocument();
  });

  it("triggers onConfirmarRecepcion when clicking 'Confirmar Recepción' in pendiente_llave state", async () => {
    const user = userEvent.setup();
    const handlers = createBaseHandlers();
    const turno: TurnoActivo = {
      id: "ticket-2",
      patente: "AE987ZZ",
      estado: "pendiente_llave",
      creadoEn: null,
    };

    render(<KanbanCard turno={turno} {...handlers} />);

    expect(screen.getByText("Sin WhatsApp registrado")).toBeInTheDocument();
    await user.click(
      screen.getByRole("button", { name: /confirmar recepción/i })
    );

    expect(handlers.onConfirmarRecepcion).toHaveBeenCalledTimes(1);
    expect(handlers.onConfirmarRecepcion).toHaveBeenCalledWith(turno);
  });

  it("triggers onMarcarListo and onCancelar when vehicle is in lavado state", async () => {
    const user = userEvent.setup();
    const handlers = createBaseHandlers();
    const turno: TurnoActivo = {
      id: "ticket-3",
      patente: "AC456XY",
      estado: "lavado",
      creadoEn: null,
    };

    render(<KanbanCard turno={turno} {...handlers} />);

    await user.click(screen.getByRole("button", { name: /marcar listo/i }));
    expect(handlers.onMarcarListo).toHaveBeenCalledWith(turno);

    await user.click(screen.getByRole("button", { name: /cancelar turno/i }));
    expect(handlers.onCancelar).toHaveBeenCalledWith(turno);
  });

  it("renders 'Entregado' and hides 'Cancelar turno' when vehicle is ready (listo)", async () => {
    const user = userEvent.setup();
    const handlers = createBaseHandlers();
    const turno: TurnoActivo = {
      id: "ticket-4",
      patente: "AD111AA",
      estado: "listo",
      creadoEn: null,
    };

    render(<KanbanCard turno={turno} {...handlers} />);

    expect(
      screen.queryByRole("button", { name: /cancelar turno/i })
    ).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /entregado/i }));
    expect(handlers.onEntregar).toHaveBeenCalledWith(turno);
  });
});

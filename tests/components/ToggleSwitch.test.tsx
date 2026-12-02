import React from "react";
import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ToggleSwitch } from "@/components/ui/ToggleSwitch";

describe("ToggleSwitch component", () => {
  it("renders label and description and reflects checked state", () => {
    render(
      <ToggleSwitch
        checked={true}
        onChange={vi.fn()}
        label="Semáforo Público"
        description="Mostrando demora en /"
      />
    );

    expect(screen.getByText("Semáforo Público")).toBeInTheDocument();
    expect(screen.getByText("Mostrando demora en /")).toBeInTheDocument();
    expect(screen.getByRole("checkbox")).toBeChecked();
  });

  it("calls onChange with toggled boolean value when clicked", async () => {
    const user = userEvent.setup();
    const handleChange = vi.fn();

    render(
      <ToggleSwitch
        checked={false}
        onChange={handleChange}
        label="Semáforo Público"
      />
    );

    await user.click(screen.getByRole("checkbox"));
    expect(handleChange).toHaveBeenCalledTimes(1);
    expect(handleChange).toHaveBeenCalledWith(true);
  });

  it("does not trigger onChange when disabled", async () => {
    const user = userEvent.setup();
    const handleChange = vi.fn();

    render(
      <ToggleSwitch
        checked={true}
        disabled={true}
        onChange={handleChange}
        label="Semáforo Público"
      />
    );

    const checkbox = screen.getByRole("checkbox");
    expect(checkbox).toBeDisabled();
    await user.click(checkbox);
    expect(handleChange).not.toHaveBeenCalled();
  });
});

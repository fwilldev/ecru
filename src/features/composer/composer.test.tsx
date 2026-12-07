// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import "../../i18n";
import { TooltipProvider } from "../../components";
import { actions, getState } from "../../data/store";
import { CommandPalette } from "../../shell/command-palette";
import { Composer } from "./Composer";

beforeAll(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
  Element.prototype.scrollIntoView ??= () => undefined;
});
afterEach(cleanup);

const generateButton = () => {
  const b = document.querySelector<HTMLButtonElement>("button.generate");
  if (!b) throw new Error("no Generate button");
  return b;
};
const ctrlEnter = () => fireEvent.keyDown(window, { key: "Enter", ctrlKey: true, metaKey: false });

describe("Generate follows the blocker (one source)", () => {
  it("disables the button, the shortcut and the palette item with the reason", () => {
    const generate = vi.spyOn(actions, "generate").mockImplementation(() => undefined);
    render(
      <TooltipProvider>
        <Composer onCollapse={() => undefined} />
        <CommandPalette open onOpenChange={() => undefined} onShortcuts={() => undefined} />
      </TooltipProvider>,
    );
    expect(getState().scenario).toBe("sample");

    act(() => actions.composer({ prompt: "a lighthouse at dusk" }));
    expect(generateButton().disabled).toBe(false);
    ctrlEnter();
    expect(generate).toHaveBeenCalledTimes(1);

    act(() => actions.composer({ prompt: "" }));
    expect(generateButton().disabled).toBe(true);
    expect(screen.getAllByText("Write a prompt first").length).toBeGreaterThan(0);
    expect(generateButton().getAttribute("aria-describedby")).toBe("composer-preflight");
    const item = screen.getByRole("option", { name: /Generate/ });
    expect(item.getAttribute("aria-disabled")).toBe("true");
    ctrlEnter();
    expect(generate).toHaveBeenCalledTimes(1);

    act(() => actions.composer({ prompt: "a lighthouse at dusk" }));
    expect(screen.getByRole("option", { name: /Generate/ }).getAttribute("aria-disabled")).toBe(
      "false",
    );
  });
});

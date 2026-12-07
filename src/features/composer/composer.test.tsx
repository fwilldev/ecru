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

describe("merged models", () => {
  it("lists one entry per model, switches its provider and remembers the choice", () => {
    act(() => actions.setScenario("sample"));
    act(() => actions.setModality("image"));
    act(() => actions.setTask("t2i"));
    act(() => actions.setModel("image:seedream 4"));
    // Cheapest offer by default.
    expect(getState().composer.offer).toBe("spicyapi:seedream-4");
    act(() => actions.setOffer("openrouter:bytedance/seedream-4.0"));
    expect(getState().composer).toMatchObject({
      modelKey: "image:seedream 4",
      offer: "openrouter:bytedance/seedream-4.0",
    });
    // Another model and back, and another task of the same model: the choice sticks.
    act(() => actions.setModel("image:flux 1.1 pro"));
    act(() => actions.setModel("image:seedream 4"));
    expect(getState().composer.offer).toBe("openrouter:bytedance/seedream-4.0");
    act(() => actions.setTask("edit"));
    expect(getState().composer.offer).toBe("openrouter:bytedance/seedream-4.0");
    // The timeline fixture still picks by an offer's name.
    act(() => actions.setModel("Flux Kontext Pro"));
    expect(getState().composer.modelKey).toBe("image:flux kontext pro");
  });
});

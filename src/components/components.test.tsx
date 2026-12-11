// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import "../i18n";
import {
  Button,
  ContentLabel,
  EmptyState,
  Input,
  Kbd,
  ModelPicker,
  ModelSelect,
  type ProviderOffer,
  Segmented,
  modelFilter,
  type ModelOption,
  Switch,
  TooltipProvider,
} from ".";

afterEach(cleanup);

describe("components", () => {
  it("Button in loading state is busy and ignores clicks", () => {
    const onClick = vi.fn();
    render(
      <Button loading onClick={onClick}>
        {"Go"}
      </Button>,
    );
    const btn = screen.getByRole("button");
    expect(btn.getAttribute("aria-busy")).toBe("true");
    fireEvent.click(btn);
    expect(onClick).not.toHaveBeenCalled();
  });

  it("Button disabled state blocks clicks", () => {
    const onClick = vi.fn();
    render(
      <Button disabled onClick={onClick} variant="primary">
        {"Go"}
      </Button>,
    );
    const btn = screen.getByRole("button");
    expect(btn.className).toContain("btn-primary");
    fireEvent.click(btn);
    expect(onClick).not.toHaveBeenCalled();
  });

  it("Input marks the invalid and disabled states", () => {
    render(<Input aria-label="seed" invalid disabled />);
    const input = screen.getByLabelText("seed");
    expect(input.getAttribute("aria-invalid")).toBe("true");
    expect(input.parentElement?.dataset.invalid).toBe("true");
    expect(input.parentElement?.dataset.disabled).toBe("true");
  });

  it("Switch toggles through its label", () => {
    const onChange = vi.fn();
    render(<Switch checked={false} onCheckedChange={onChange} label={"Blur"} />);
    fireEvent.click(screen.getByRole("switch"));
    expect(onChange).toHaveBeenCalledWith(true);
  });

  it("Segmented never deselects to an empty value", () => {
    const onChange = vi.fn();
    render(
      <Segmented
        aria-label="media"
        value="a"
        onValueChange={onChange}
        options={[
          { value: "a", label: "A" },
          { value: "b", label: "B" },
        ]}
      />,
    );
    fireEvent.click(screen.getByText("A"));
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText("B"));
    expect(onChange).toHaveBeenCalledWith("b");
  });

  it("ContentLabel differs by style class, not color", () => {
    const { container } = render(
      <>
        <ContentLabel level="filtered" />
        <ContentLabel level="permissive" />
        <ContentLabel level="explicit" />
      </>,
    );
    const classes = [...container.querySelectorAll(".clabel")].map((e) => e.className);
    expect(classes).toEqual(["clabel", "clabel clabel-permissive", "clabel clabel-explicit"]);
    expect(container.textContent).toBe("FilteredPermissiveExplicit");
  });

  it("EmptyState renders title, body and action", () => {
    render(
      <TooltipProvider>
        <EmptyState icon={null} title={"Empty"} body={"Body"} actions={<Button>{"Act"}</Button>} />
      </TooltipProvider>,
    );
    expect(screen.getByRole("heading").textContent).toBe("Empty");
    expect(screen.getByText("Body")).toBeTruthy();
    expect(screen.getByRole("button").textContent).toBe("Act");
  });

  it("Kbd renders one key cap per part", () => {
    const { container } = render(<Kbd keys="mod+shift+k" />);
    expect(container.querySelectorAll("kbd")).toHaveLength(3);
  });
});

describe("ModelPicker search", () => {
  const model = (name: string, family: string): ModelOption => ({
    id: name,
    name,
    family,
    mark: family.slice(0, 3).toUpperCase(),
    sub: family,
    providers: [],
  });
  const models = [
    model("FLUX.1 Krea", "Krea"),
    model("Flux Pro", "Krea"),
    model("Krea 1", "Other"),
    model("Wan 2.5", "Wan"),
  ];

  it("matches the model name as a plain substring, never the family", () => {
    globalThis.ResizeObserver ??= class {
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver;
    Element.prototype.scrollIntoView ??= () => undefined;
    const onValueChange = vi.fn();
    render(<ModelPicker models={models} defaultOpen onValueChange={onValueChange} />);
    const search = screen.getByRole("combobox");
    fireEvent.change(search, { target: { value: "KREA" } });
    const names = () =>
      screen.getAllByRole("option").map((o) => o.querySelector(".menu-text")?.textContent);
    expect(names()).toEqual(["FLUX.1 Krea", "Krea 1"]);
    fireEvent.change(search, { target: { value: "wn" } });
    expect(screen.queryAllByRole("option")).toHaveLength(0);
    fireEvent.change(search, { target: { value: "2.5" } });
    expect(screen.getAllByRole("option")).toHaveLength(1);
    // Enabled items are not marked disabled (A2: cmdk writes data-disabled="false").
    expect(screen.getByRole("option").getAttribute("aria-disabled")).toBe("false");
    fireEvent.keyDown(search, { key: "Enter" });
    expect(onValueChange).toHaveBeenCalledWith("Wan 2.5");
  });

  it("modelFilter is case-insensitive and empty search keeps everything", () => {
    expect(modelFilter("Krea 1", "")).toBe(1);
    expect(modelFilter("Krea 1", " kREa ")).toBe(1);
    expect(modelFilter("Flux Pro", "krea")).toBe(0);
  });
});

describe("ModelPicker providers", () => {
  const offer = (provider: string) => ({
    id: `${provider}:m`,
    name: provider,
    provider,
    price: "$0.03/img",
    content: "filtered" as const,
  });
  const model = (name: string, providers: string[]): ModelOption => ({
    id: name,
    name,
    family: "Seedream",
    mark: "SEE",
    sub: "Seedream",
    providers: providers.map(offer),
  });
  const models = [
    model("Seedream 5.5", ["SpicyAPI", "NanoGPT", "OpenRouter"]),
    model("Seedream 5.0 Lite", ["NanoGPT"]),
    model("Seedream 4.5", ["SpicyAPI", "OpenRouter"]),
  ];

  it("filters by provider and shows each row's providers", () => {
    globalThis.ResizeObserver ??= class {
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver;
    Element.prototype.scrollIntoView ??= () => undefined;
    render(<ModelPicker models={models} value="Seedream 5.5" provider="NanoGPT:m" defaultOpen />);
    const rows = () =>
      screen
        .getAllByRole("option")
        .map((o) => [o.querySelector(".menu-text")?.textContent, o.lastElementChild?.textContent]);
    expect(rows()).toEqual([
      ["Seedream 5.5", "SpicyAPI +2"],
      ["Seedream 5.0 Lite", "NanoGPT"],
      ["Seedream 4.5", "SpicyAPI · OpenRouter"],
    ]);
    fireEvent.click(screen.getByRole("radio", { name: "OpenRouter" }));
    expect(rows().map((r) => r[0])).toEqual(["Seedream 5.5", "Seedream 4.5"]);
    // The card says which provider runs the model and offers the others.
    expect(screen.getByText("Seedream · on NanoGPT")).toBeTruthy();
    expect(
      screen.getAllByRole("radio", { name: /SpicyAPI|NanoGPT|OpenRouter/ }).length,
    ).toBeGreaterThan(3);
  });
});

describe("Model Elo and ModelSelect", () => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
  Element.prototype.scrollIntoView ??= () => undefined;

  it("shows the chosen model's Elo on the picker card", () => {
    const models: ModelOption[] = [
      {
        id: "a",
        name: "Seedream 5.5",
        family: "Seedream",
        mark: "SEE",
        sub: "Seedream",
        elo: { value: 1170, title: "Elo" },
        providers: [],
      },
    ];
    render(<ModelPicker models={models} value="a" />);
    expect(screen.getByRole("button", { name: "Choose a model" }).textContent).toContain("1170");
  });

  const offer = (id: string, provider: string, price: string, name = provider) => ({
    id,
    name,
    provider,
    price,
    content: "filtered" as const,
  });
  const choice = (
    id: string,
    name: string,
    family: string,
    providers: ProviderOffer[],
    elo?: number,
  ): ModelOption => ({
    id,
    name,
    family,
    mark: "",
    sub: "",
    elo: elo ? { value: elo, title: "Elo" } : undefined,
    from: providers[0]?.price,
    providers,
  });
  const models = [
    choice(
      "flux",
      "FLUX.2",
      "FLUX",
      [offer("n:f", "NanoGPT", "$0.02/img"), offer("s:f", "SpicyAPI", "$0.03/img")],
      1100,
    ),
    choice("sd", "Seedream 5.5", "Seedream", [
      offer("n:a", "NanoGPT", "$0.02/img", "NanoGPT · seedream-v5.5"),
      offer("n:b", "NanoGPT", "$0.03/img", "NanoGPT · bytedance/seedream/v5.5"),
      offer("s:s", "SpicyAPI", "$0.02/img"),
    ]),
  ];

  it("lists one row per model, pins, offers none and shows the chosen model's providers", () => {
    const onValueChange = vi.fn();
    render(
      <ModelSelect
        aria-label="Model"
        models={models}
        value="s:f"
        noneLabel="None"
        pinned={{ heading: "Recommended", values: ["sd"] }}
        onValueChange={onValueChange}
      />,
    );
    const trigger = screen.getByRole("button", { name: "Model" });
    expect(trigger.textContent).toContain("FLUX.2");
    expect(trigger.textContent).toContain("1100");
    expect(trigger.textContent).toContain("SpicyAPI");
    fireEvent.click(trigger);
    const names = screen
      .getAllByRole("option")
      .map((o) => o.querySelector(".menu-text")?.textContent);
    expect(names).toEqual(["None", "Seedream 5.5", "FLUX.2"]);
    // The provider filter lists providers once, not every endpoint.
    expect(screen.getAllByRole("radio").map((r) => r.textContent)).toContain("NanoGPT");
    expect(screen.getByRole("radiogroup", { name: "Providers of FLUX.2" })).toBeTruthy();
    fireEvent.click(screen.getByRole("radio", { name: /^NanoGPT.*\$0\.02/ }));
    expect(onValueChange).toHaveBeenCalledWith("n:f");
  });

  it("picking a model keeps the provider when it has the model, else takes the cheapest", () => {
    const onValueChange = vi.fn();
    render(
      <ModelSelect aria-label="Model" models={models} value="s:f" onValueChange={onValueChange} />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Model" }));
    fireEvent.click(screen.getByRole("option", { name: /Seedream 5\.5/ }));
    expect(onValueChange).toHaveBeenCalledWith("s:s");
  });
});

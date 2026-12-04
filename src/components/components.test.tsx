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
  Segmented,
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

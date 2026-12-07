// @vitest-environment jsdom
import { render, renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { FRESH_MS, markFinished, useFresh, useIndicator, useSettled } from "./motion";

describe("motion helpers", () => {
  it("useFresh only for items created moments ago", () => {
    expect(renderHook(() => useFresh(Date.now())).result.current).toBe(true);
    expect(renderHook(() => useFresh(Date.now() - FRESH_MS - 1)).result.current).toBe(false);
  });

  it("useSettled reports running → done once, not items mounted as done", () => {
    const { result, rerender } = renderHook(({ s }) => useSettled("a", s), {
      initialProps: { s: "running" },
    });
    expect(result.current[0]).toBeNull();
    rerender({ s: "done" });
    expect(result.current[0]).toBe("done");
    expect(renderHook(() => useSettled("b", "done")).result.current[0]).toBeNull();
  });

  it("useSettled picks up ids marked as finished", () => {
    markFinished(["c"]);
    expect(renderHook(() => useSettled("c", "done")).result.current[0]).toBe("done");
  });

  it("useIndicator shows the indicator only while a child is active", () => {
    function Bar({ on }: { on: number | null }) {
      const ref = useIndicator<HTMLDivElement>('[aria-pressed="true"]');
      return (
        <div ref={ref} data-testid="bar">
          {[0, 1].map((i) => (
            <button key={i} type="button" aria-pressed={on === i} />
          ))}
        </div>
      );
    }
    const { getByTestId, rerender } = render(<Bar on={1} />);
    const bar = getByTestId("bar");
    expect(bar.style.getPropertyValue("--ind-o")).toBe("1");
    rerender(<Bar on={null} />);
    return Promise.resolve().then(() => expect(bar.style.getPropertyValue("--ind-o")).toBe("0"));
  });
});

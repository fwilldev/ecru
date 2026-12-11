import { describe, expect, it } from "vitest";
import { activityOf } from "./Message";
import type { UiToolLog } from "./state";

const call = (name: string, running: boolean) => ({ name, running }) as UiToolLog;

describe("activityOf", () => {
  it("names the running tool call and falls back to thinking", () => {
    expect(activityOf([])).toBe("thinking");
    expect(activityOf([call("list_models", true)])).toBe("models");
    expect(activityOf([call("list_models", false), call("search_library", true)])).toBe("library");
    expect(activityOf([call("propose_plan", true)])).toBe("plan");
    expect(activityOf([call("list_models", false)])).toBe("thinking");
    expect(activityOf([call("unknown_tool", true)])).toBe("thinking");
  });
});

import { describe, expect, it } from "vitest";
import { isNewerFile, kindRows, share } from "./data-transfer";

const c = (n: number, p = 0, u = 0, r = 0) => ({ new: n, present: p, updated: u, renamed: r });

describe("data transfer helpers", () => {
  it("lists known kinds in order, without empty ones", () => {
    const rows = kindRows({
      snippets: c(0, 0, 0, 1),
      media: c(3, 2),
      unknown: c(9),
      chats: c(0),
      settings: c(1),
    });
    expect(rows.map((r) => r.kind)).toEqual(["media", "snippets", "settings"]);
    expect(rows[0]).toEqual({ kind: "media", new: 3, present: 2, updated: 0, renamed: 0 });
    expect(kindRows({ settings: c(1) }, false)).toEqual([]);
  });

  it("turns progress into a share and spots newer files", () => {
    expect(share(null)).toBe(0);
    expect(share({ phase: "export", step: "files", done: 5, total: 0 })).toBe(0);
    expect(share({ phase: "import", step: "media", done: 3, total: 4 })).toBe(0.75);
    expect(share({ phase: "import", step: "media", done: 9, total: 4 })).toBe(1);
    expect(isNewerFile("update:this file comes from a newer Ecru (0.3.0)")).toBe(true);
    expect(isNewerFile("not an Ecru export")).toBe(false);
  });
});

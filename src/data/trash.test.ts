import { describe, expect, it } from "vitest";
import { sampleAssets } from "./assets";
import { characterTag, expired, restoreAssets, trashAssets } from "./trash";

const DAY = 24 * 60 * 60 * 1000;

describe("trash", () => {
  const assets = sampleAssets().slice(0, 4);
  const ids = assets.map((a) => a.id);

  it("restores both kinds of deletion to their place in time", () => {
    const removed = trashAssets(assets, [], [ids[1] ?? ""], "removed", 10);
    const both = trashAssets(removed.assets, removed.trash, [ids[3] ?? ""], "file", 20);
    expect(both.assets.map((a) => a.id)).toEqual([ids[0], ids[2]]);
    expect(both.trash.map((x) => [x.id, x.kind])).toEqual([
      [ids[3], "file"],
      [ids[1], "removed"],
    ]);
    const back = restoreAssets(both.assets, both.trash, [ids[1] ?? "", ids[3] ?? ""]);
    expect(back.trash).toEqual([]);
    expect(back.assets.map((a) => a.id)).toEqual(
      [...assets].sort((a, b) => a.createdAt - b.createdAt).map((a) => a.id),
    );
  });

  it("deleting again replaces the entry instead of doubling it", () => {
    const once = trashAssets(assets, [], [ids[0] ?? ""], "removed", 1);
    const first = assets.slice(0, 1);
    const again = trashAssets([...once.assets, ...first], once.trash, [ids[0] ?? ""], "file", 2);
    expect(again.trash.map((x) => [x.id, x.kind])).toEqual([[ids[0], "file"]]);
  });

  it("empties only entries older than the setting, and never when it is off", () => {
    const now = 100 * DAY;
    const t = trashAssets(assets, [], [ids[0] ?? ""], "removed", now - 31 * DAY);
    const u = trashAssets(t.assets, t.trash, [ids[1] ?? ""], "file", now - DAY);
    expect(expired(u.trash, 30, now)).toEqual([ids[0]]);
    expect(expired(u.trash, 0, now)).toEqual([]);
  });

  it("tags a character with its plain name, one word", () => {
    expect(characterTag("Mila")).toBe("Mila");
    expect(characterTag("  Mila  Rose ")).toBe("Mila-Rose");
  });
});

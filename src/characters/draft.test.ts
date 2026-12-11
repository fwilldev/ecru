import { describe, expect, it } from "vitest";
import {
  freshDraft,
  landResults,
  lastCount,
  listDrafts,
  migrateLegacyDraft,
  newDraftKey,
  parseDraft,
  putDraft,
  resumePending,
  getDraft,
  type Draft,
} from "./draft";

const asset = (id: string, jobId: string, status: "done" | "running" | "failed" = "done") => ({
  id,
  jobId,
  kind: "image" as const,
  status,
});

describe("character drafts", () => {
  it("round-trips through storage", () => {
    const d: Draft = {
      ...freshDraft(),
      step: "body",
      fields: { ...freshDraft().fields, face: "green eyes" },
      outfits: [{ key: "k", name: "Casual", prompt: "denim", sides: true }],
      activeOutfit: "k",
      faceModel: "spicyapi|seedream",
      count: 3,
      draft: false,
      extras: ["profile"],
      candidates: { face: ["a1", "a2"] },
      chosen: { face: "a1" },
      pending: { body: { since: 5, n: 2, jobs: ["j1"] } },
      name: "Mara",
      dirty: true,
    };
    expect(parseDraft(JSON.stringify(d))).toEqual(d);
  });

  it("rejects junk and repairs bad fields", () => {
    expect(parseDraft(null)).toBeNull();
    expect(parseDraft("{")).toBeNull();
    expect(parseDraft("[]")).toBeNull();
    const d = parseDraft(
      JSON.stringify({ fields: { face: 1, hair: "red" }, step: "nope", count: 9, extras: ["x"] }),
    );
    expect(d?.step).toBe("describe");
    expect(d?.fields.hair).toBe("red");
    expect(d?.fields.face).toBe("");
    expect(d?.count).toBeGreaterThanOrEqual(1);
    expect(d?.count).toBeLessThanOrEqual(4);
    expect(d?.extras).toEqual([]);
  });

  it("drops generations without job ids on restore (nothing left to wait for)", () => {
    const d = parseDraft(
      JSON.stringify({
        ...freshDraft(),
        pending: { face: { since: 1, n: 2, jobs: [] }, body: { since: 1, n: 1, jobs: ["j"] } },
      }),
    );
    expect(Object.keys(d?.pending ?? {})).toEqual(["body"]);
  });

  it("lands results first, deduped, and auto-picks a lone result except for the face", () => {
    const d = {
      ...freshDraft(),
      candidates: { body: ["old"] },
      pending: { body: { since: 1, n: 1, jobs: [] } },
    };
    const next = landResults(d, "body", ["new", "old"]);
    expect(next.candidates.body).toEqual(["new", "old"]);
    expect(next.chosen.body).toBe("new");
    expect(next.pending).toEqual({});
    expect(landResults(freshDraft(), "face", ["f"]).chosen.face).toBeUndefined();
  });

  it("resumes a generation from before a restart once the library has it", () => {
    const d = { ...freshDraft(), pending: { face: { since: 1, n: 2, jobs: ["j1", "j2"] } } };
    // One job still running: wait.
    const running = resumePending(d, [asset("a", "j1"), asset("j2", "j2", "running")], true);
    expect(running).toBe(d);
    // Both done: their images land.
    const done = resumePending(d, [asset("a", "j1"), asset("b", "j2"), asset("x", "other")], true);
    expect(done.candidates.face).toEqual(["a", "b"]);
    expect(done.pending).toEqual({});
    // Unknown to a loaded library (failed, other project): cleared, nothing lands.
    expect(resumePending(d, [], true).pending).toEqual({});
    // Library still loading: keep waiting.
    expect(resumePending(d, [], false)).toBe(d);
    // Slots this session awaits itself are left alone.
    expect(resumePending(d, [asset("a", "j1"), asset("b", "j2")], true, () => true)).toBe(d);
  });
});

it("defaults to one variant", () => {
  expect(lastCount()).toBe(1);
  expect(freshDraft().count).toBe(1);
});

describe("draft list", () => {
  it("lists only worked-on drafts, new ones first, and migrates the legacy key", () => {
    putDraft("char1", { ...freshDraft(), dirty: true });
    putDraft("char2", freshDraft());
    putDraft("legacy-probe", { ...freshDraft(), candidates: { face: ["a"] } });
    putDraft("new", { ...freshDraft(), name: "Old", dirty: true });
    migrateLegacyDraft();
    expect(getDraft("new")).toBeNull();
    const keys = listDrafts().map((x) => x.key);
    expect(keys[0]).toMatch(/^new:/);
    expect(keys).toContain("char1");
    expect(keys).toContain("legacy-probe");
    expect(keys).not.toContain("char2");
    const k = newDraftKey();
    putDraft(k, { ...freshDraft(), dirty: true });
    putDraft(k, null);
    expect(listDrafts().map((x) => x.key)).not.toContain(k);
  });
});

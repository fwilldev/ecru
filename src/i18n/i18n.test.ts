import { describe, expect, it } from "vitest";
import i18n from "./index";
import en from "./en.json";

function leafKeys(obj: object, prefix = ""): string[] {
  return Object.entries(obj).flatMap(([k, v]) =>
    typeof v === "object" && v !== null
      ? leafKeys(v as object, `${prefix}${k}.`)
      : [`${prefix}${k}`],
  );
}

describe("i18n", () => {
  it("resolves every en key to its string", () => {
    const keys = leafKeys(en);
    expect(keys.length).toBeGreaterThan(0);
    for (const key of keys) {
      expect(i18n.exists(key)).toBe(true);
    }
  });

  it("uses en as the only language", () => {
    expect(i18n.language).toBe("en");
    expect(Object.keys(i18n.options.resources ?? {})).toEqual(["en"]);
  });
});

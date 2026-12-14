import { describe, expect, it } from "vitest";
import {
  LATEST_LINKS,
  STABLE_ENDPOINT,
  UNSIGNED_NOTE,
  assets,
  latestDownloadUrl,
  manifest,
  parseTag,
  releaseNotes,
  stableVersion,
} from "./release-stable.mjs";

describe("versions and tags", () => {
  it("accepts only plain x.y.z", () => {
    expect(stableVersion("0.1.0")).toBe("0.1.0");
    for (const bad of ["0.1.0-dev.3", "0.1", "v0.1.0", "0.1.0+build"]) {
      expect(() => stableVersion(bad)).toThrow(/plain x\.y\.z/);
    }
  });

  it("parses tags with or without v", () => {
    expect(parseTag("v0.1.0")).toBe("v0.1.0");
    expect(parseTag("1.2.3")).toBe("v1.2.3");
    expect(() => parseTag("v0.1.0-dev.1")).toThrow();
    expect(() => parseTag(undefined)).toThrow();
  });
});

describe("assets", () => {
  it("uses readable, version-carrying names", () => {
    const names = Object.values(assets("0.1.0")).map((a) => a.name);
    expect(names).toEqual([
      "Ecru_0.1.0_macOS_AppleSilicon.dmg",
      "Ecru_0.1.0_macOS_AppleSilicon.app.tar.gz",
      "Ecru_0.1.0_Windows_x64-setup.exe",
      "Ecru_0.1.0_Linux_x64.AppImage",
      "Ecru_0.1.0_Linux_amd64.deb",
    ]);
  });

  it("maps Tauri's output names", () => {
    const a = assets("0.1.0");
    expect(a.winSetup.src).toBe("Ecru_0.1.0_x64-setup.exe");
    expect(a.appImage.src).toBe("Ecru_0.1.0_amd64.AppImage");
    expect(a.deb.src).toBe("Ecru_0.1.0_amd64.deb");
  });
});

describe("manifest", () => {
  const a = assets("0.1.0");
  const signatures = Object.fromEntries(
    Object.values(a)
      .filter((x) => x.platform)
      .map((x) => [x.name, `sig-${x.name}`]),
  );

  it("lists every platform with a URL matching the uploaded asset name", () => {
    const m = manifest({ version: "0.1.0", notes: "n", date: "2026-12-09T00:00:00Z", signatures });
    expect(Object.keys(m.platforms).sort()).toEqual([
      "darwin-aarch64",
      "linux-x86_64",
      "linux-x86_64-deb",
      "windows-x86_64",
    ]);
    expect(m.platforms["linux-x86_64"]).toEqual({
      signature: "sig-Ecru_0.1.0_Linux_x64.AppImage",
      url: "https://github.com/fwilldev/ecru/releases/download/v0.1.0/Ecru_0.1.0_Linux_x64.AppImage",
    });
    expect(m.platforms["windows-x86_64"].url).toMatch(
      /\/v0\.1\.0\/Ecru_0\.1\.0_Windows_x64-setup\.exe$/,
    );
    expect(m).toMatchObject({ version: "0.1.0", notes: "n", pub_date: "2026-12-09T00:00:00Z" });
  });

  it("refuses a missing signature", () => {
    const partial = Object.fromEntries(
      Object.entries(signatures).filter(([k]) => k !== a.deb.name),
    );
    expect(() => manifest({ version: "0.1.0", notes: "", date: "", signatures: partial })).toThrow(
      /no signature for Ecru_0\.1\.0_Linux_amd64\.deb/,
    );
  });

  it("is served from the latest release", () => {
    expect(STABLE_ENDPOINT).toBe(
      "https://github.com/fwilldev/ecru/releases/latest/download/latest.json",
    );
  });
});

describe("release notes", () => {
  it("flags unsigned macOS builds", () => {
    expect(releaseNotes(" hi ", false)).toBe(`${UNSIGNED_NOTE}\n\nhi`);
    expect(releaseNotes("hi", true)).toBe("hi");
  });
});

describe("latest download links", () => {
  it("names a version-less copy for each download that exists", () => {
    const a = assets("0.1.0");
    for (const [key, name] of Object.entries(LATEST_LINKS)) {
      expect(a[key]).toBeDefined();
      expect(name).not.toMatch(/\d+\.\d+\.\d+/);
      expect(a[key].name.endsWith(name.slice(name.lastIndexOf(".")))).toBe(true);
    }
    expect(latestDownloadUrl(LATEST_LINKS.dmg)).toBe(
      "https://github.com/fwilldev/ecru/releases/latest/download/Ecru_macOS_AppleSilicon.dmg",
    );
  });
});

// Pure parts of scripts/release-stable (tested in release-stable.test.mjs).

export const REPO = "fwilldev/ecru";
export const STABLE_ENDPOINT = `https://github.com/${REPO}/releases/latest/download/latest.json`;

/** The stable version is the plain `x.y.z` from tauri.conf.json; suffixes belong to dev builds. */
export function stableVersion(confVersion) {
  if (!/^\d+\.\d+\.\d+$/.test(confVersion)) {
    throw new Error(`tauri.conf.json version "${confVersion}" is not a plain x.y.z version`);
  }
  return confVersion;
}

export const tagFor = (version) => `v${version}`;

/** Accepts `v1.2.3` or `1.2.3`, returns the tag. */
export function parseTag(arg) {
  const m = /^v?(\d+\.\d+\.\d+)$/.exec(arg ?? "");
  if (!m) throw new Error(`expected a tag like v0.1.0, got "${arg}"`);
  return tagFor(m[1]);
}

/**
 * Release asset names. `src` is what Tauri produces, `name` the readable name on GitHub;
 * `platform` marks files the updater downloads (they get a `.sig`), keyed as in latest.json.
 */
export function assets(version) {
  const v = version;
  return {
    dmg: { src: `Ecru_${v}_aarch64.dmg`, name: `Ecru_${v}_macOS_AppleSilicon.dmg` },
    macUpdate: {
      src: "Ecru.app.tar.gz",
      name: `Ecru_${v}_macOS_AppleSilicon.app.tar.gz`,
      platform: "darwin-aarch64",
    },
    winSetup: {
      src: `Ecru_${v}_x64-setup.exe`,
      name: `Ecru_${v}_Windows_x64-setup.exe`,
      platform: "windows-x86_64",
    },
    // The AppImage itself is the Linux update bundle (createUpdaterArtifacts: true, Tauri 2).
    appImage: {
      src: `Ecru_${v}_amd64.AppImage`,
      name: `Ecru_${v}_Linux_x64.AppImage`,
      platform: "linux-x86_64",
    },
    // A .deb install looks up `linux-x86_64-deb` first and would otherwise fall back to the AppImage.
    deb: {
      src: `Ecru_${v}_amd64.deb`,
      name: `Ecru_${v}_Linux_amd64.deb`,
      platform: "linux-x86_64-deb",
    },
  };
}

/**
 * Version-less copies of the downloads, so a website can link
 * `releases/latest/download/<name>` and always get the newest published release.
 */
export const LATEST_LINKS = {
  dmg: "Ecru_macOS_AppleSilicon.dmg",
  winSetup: "Ecru_Windows_x64-setup.exe",
  appImage: "Ecru_Linux_x64.AppImage",
  deb: "Ecru_Linux_amd64.deb",
};

export const latestDownloadUrl = (file) =>
  `https://github.com/${REPO}/releases/latest/download/${file}`;

export const downloadUrl = (version, file) =>
  `https://github.com/${REPO}/releases/download/${tagFor(version)}/${file}`;

/** latest.json for the stable channel; `signatures` maps asset name to its `.sig` content. */
export function manifest({ version, notes, date, signatures }) {
  const platforms = {};
  for (const a of Object.values(assets(version))) {
    if (!a.platform) continue;
    const signature = signatures[a.name];
    if (!signature) throw new Error(`no signature for ${a.name}`);
    platforms[a.platform] = { signature, url: downloadUrl(version, a.name) };
  }
  return { version, notes, pub_date: date, platforms };
}

export const UNSIGNED_NOTE =
  "> **macOS: unsigned build.** This build is not signed with an Apple Developer ID or notarized. " +
  "After copying Ecru to Applications, right-click it and choose Open " +
  "(or System Settings › Privacy & Security › Open Anyway).";

export function releaseNotes(note, signed) {
  return [signed ? "" : UNSIGNED_NOTE, note.trim()].filter(Boolean).join("\n\n");
}

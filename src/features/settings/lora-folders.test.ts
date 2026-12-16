import { describe, expect, it } from "vitest";
import { loraFolderAdvice } from "./lora-folders";

const win = { path: "C:\\ComfyUI\\models\\loras", exists: true };

describe("loraFolderAdvice", () => {
  it("says nothing when ComfyUI reports no folders", () => {
    expect(loraFolderAdvice("", [])).toBeNull();
    expect(loraFolderAdvice("/x", [])).toBeNull();
  });

  it("suggests the one existing folder when none is set", () => {
    expect(loraFolderAdvice(" ", [win, { path: "D:\\gone", exists: false }])).toEqual({
      kind: "suggest",
      path: win.path,
      paths: [],
    });
    expect(loraFolderAdvice("", [win, { path: "D:\\more", exists: true }])).toBeNull();
  });

  it("accepts a reported folder or a subfolder, ignoring case, separators and trailing slashes", () => {
    expect(loraFolderAdvice("c:/comfyui/models/loras/", [win])).toBeNull();
    expect(loraFolderAdvice("C:\\ComfyUI\\models\\loras\\ecru", [win])).toBeNull();
  });

  it("rejects Ecru's own data folder, offering ComfyUI's", () => {
    const data = "C:\\Users\\f\\AppData\\Roaming\\de.wss.ecru";
    expect(loraFolderAdvice(`${data}\\loras`, [win], data)).toEqual({
      kind: "own",
      path: win.path,
      paths: [win.path],
    });
    expect(loraFolderAdvice(data, [], data)).toEqual({ kind: "own", path: null, paths: [] });
    expect(loraFolderAdvice(`${data}-other`, [], data)).toBeNull();
    expect(loraFolderAdvice("", [win], data)?.kind).toBe("suggest");
  });

  it("warns about a folder ComfyUI does not read", () => {
    expect(loraFolderAdvice("C:\\ComfyUI\\models\\loras2", [win])).toEqual({
      kind: "unread",
      path: win.path,
      paths: [win.path],
    });
    const two = [win, { path: "D:\\more", exists: true }];
    expect(loraFolderAdvice("E:\\x", two)).toEqual({
      kind: "unread",
      path: null,
      paths: [win.path, "D:\\more"],
    });
  });
});

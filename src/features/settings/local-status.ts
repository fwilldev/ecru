import { llmModels, localCheck, localList, localTest, type ProviderInfo } from "../../core";

export type LocalStatus = "ready" | "notRunning" | "notInstalled" | "notSet";

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** Runs on this computer: a `local` package (ComfyUI, ai-toolkit) or a prompt AI server on loopback. */
export function isLocal(p: ProviderInfo): boolean {
  if (p.local) return true;
  try {
    return !!p.llm?.base_url && LOOPBACK.has(new URL(p.llm.base_url).hostname);
  } catch {
    return false;
  }
}

const core = { llmModels, localCheck, localList, localTest };

/**
 * Whether a local provider can run now: a server must answer (ComfyUI's stats, the prompt AI's model
 * list), a command tool must find its program. Without a URL or folder it is not set up yet.
 */
export async function localStatus(p: ProviderInfo, api: typeof core = core): Promise<LocalStatus> {
  const ok = () => "ready" as const;
  if (!p.local) return api.llmModels(p.id, true).then(ok, () => "notRunning" as const);
  const row = (await api.localList().catch(() => [])).find((r) => r.provider === p.id);
  if (p.local.api === "command") {
    if (!row?.dir) return "notSet";
    const program = row.program || row.defaultProgram || "";
    return api.localCheck(p.id, row.dir, program).then(ok, () => "notInstalled" as const);
  }
  if (!row?.url) return "notSet";
  return api.localTest(p.id).then(ok, () => "notRunning" as const);
}

/**
 * Tests only: the bundled intel data as the core serves it (Arena rankings, aliases, capability
 * families), parsed without a YAML library.
 */
import arena from "../../config/rankings/arena.json";
import caps from "../../config/model-capabilities.yaml?raw";
import aliasesText from "../../config/rankings/aliases.yaml?raw";
import { parseFamilies, type IntelData } from "./intel";
import type { Aliases } from "./rank-match";

function parseAliases(text: string): Aliases {
  const out: Record<string, string[]> = {};
  let slug = "";
  for (const line of text.split("\n")) {
    const key = /^([a-z0-9-]+):\s*$/.exec(line);
    if (key?.[1]) {
      slug = key[1];
      out[slug] = [];
      continue;
    }
    const item = /^\s+-\s+(.+?)\s*$/.exec(line);
    if (item?.[1] && slug) out[slug]?.push(item[1].replace(/^["']|["']$/g, ""));
  }
  return out;
}

export const bundledIntel = (): IntelData => ({
  rankings: arena as unknown as IntelData["rankings"],
  aliases: parseAliases(aliasesText),
  capabilities: { families: parseFamilies(caps) },
});

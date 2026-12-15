// No imports: scripts/content-levels.mjs loads this file in plain Node.

/**
 * "GPT Image 2.6 Sunburst", "OpenAI: GPT-Image 2.6 Sunburst" and "gpt image v2.6 sunburst" →
 * "gpt image 2.6 sunburst". Brackets go (`FLUX.2 [pro]` = `FLUX.2 Pro`), a dot only stays
 * between digits.
 */
export function normModelName(name: string): string {
  return (
    (name.split(" · ")[0] ?? name)
      .replace(/^[^:]{1,40}:\s+/, "")
      // Text model ids: "anthropic/claude-opus-5.5".
      .replace(/^[\w.-]+\/(?=\S)/, "")
      .toLowerCase()
      .replace(/(?<!\d)\.|\.(?!\d)/g, " ")
      .replace(/[^a-z0-9.]+/g, " ")
      .trim()
      .split(" ")
      // "v4" = "4" = "4.0"
      .map((w) => /^v?(\d+(?:\.\d+)*)$/.exec(w)?.[1]?.replace(/(\.0)+$/, "") ?? w)
      .join(" ")
  );
}

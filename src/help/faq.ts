/** FAQ entries, one Markdown file each (`faq/<nn>-<id>.md`: a `# Question` line, then paragraphs). */
const FILES = import.meta.glob<string>("./faq/*.md", {
  query: "?raw",
  import: "default",
  eager: true,
});

export interface Faq {
  id: string;
  question: string;
  /** Paragraphs; `code` spans are marked with backticks. */
  body: string[];
}

export function parseFaq(id: string, text: string): Faq {
  const [head = "", ...rest] = text.trim().split("\n");
  return {
    id,
    question: head.replace(/^#\s*/, "").trim(),
    body: rest
      .join("\n")
      .split(/\n\s*\n/)
      .map((p) => p.replace(/\s+/g, " ").trim())
      .filter(Boolean),
  };
}

export const FAQ: Faq[] = Object.entries(FILES)
  .sort(([a], [b]) => a.localeCompare(b))
  .map(([path, text]) => parseFaq(path.replace(/^.*\/\d+-(.+)\.md$/, "$1"), text));

/** Entries whose question or text contains every word of `query`. */
export function findFaq(query: string): Faq[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return FAQ.filter((f) => {
    const hay = `${f.question} ${f.body.join(" ")}`.toLowerCase();
    return words.every((w) => hay.includes(w));
  });
}

import type { TKey } from "../i18n";

export const CATEGORIES = [
  "providers",
  "prompts",
  "local",
  "content",
  "appearance",
  "integrations",
  "data",
  "about",
] as const;
export type Category = (typeof CATEGORIES)[number];

export const isCategory = (s: string): s is Category =>
  (CATEGORIES as readonly string[]).includes(s);

export interface SettingEntry {
  /** `<category>.<name>`; the element in Settings carries it as `data-setting-id`. */
  id: string;
  label: TKey;
  /** Lower-case search words and synonyms besides the label. */
  keywords: string[];
}

/** Every searchable setting. A test checks it against the `data-setting-id` attributes in the code. */
export const SETTINGS: SettingEntry[] = [
  {
    id: "providers.keys",
    label: "settings.providers",
    keywords: [
      "key",
      "api",
      "api key",
      "provider",
      "account",
      "sign up",
      "partner",
      "default model",
    ],
  },
  {
    id: "providers.onboarding",
    label: "onboarding.reopenTitle",
    keywords: ["setup", "welcome", "onboarding", "wizard"],
  },
  {
    id: "providers.folder",
    label: "settings.providersFolder",
    keywords: ["package", "folder", "own provider", "custom provider"],
  },
  {
    id: "providers.text",
    label: "promptAi.providers",
    keywords: ["llm", "text", "key", "api", "openai", "chatgpt", "claude", "subscription"],
  },
  {
    id: "providers.endpoint",
    label: "promptAi.customEndpoint",
    keywords: ["endpoint", "custom", "openai compatible", "url", "server"],
  },
  {
    id: "providers.budgets",
    label: "settings.budgets",
    keywords: ["budget", "limit", "cap", "spend", "cost", "money"],
  },
  {
    id: "prompts.tasks",
    label: "promptAi.perTask",
    keywords: ["model", "task", "enhance", "suggest", "describe", "shots", "character", "llm"],
  },
  {
    id: "prompts.autoTag",
    label: "promptAi.task.tags",
    keywords: ["tag", "tags", "auto-tag", "autotag", "label"],
  },
  {
    id: "prompts.system",
    label: "promptAi.systemPrompts",
    keywords: ["system prompt", "prompt", "instructions"],
  },
  {
    id: "local.servers",
    label: "settings.local",
    keywords: ["comfyui", "runpod", "local", "gpu", "vram", "training", "workflow", "import"],
  },
  {
    id: "local.editorModels",
    label: "editorLocal.settingsTitle",
    keywords: ["models", "download", "sam", "segment", "background removal", "depth", "offline"],
  },
  {
    id: "local.promptAi",
    label: "local.promptAi",
    keywords: ["ollama", "lm studio", "local llm", "offline"],
  },
  {
    id: "content.hideExplicit",
    label: "settings.contentToggle.catalog.hideExplicit.title",
    keywords: ["nsfw", "explicit", "filter", "adult", "content"],
  },
  {
    id: "content.blurAll",
    label: "settings.contentToggle.library.blurAll.title",
    keywords: ["blur", "hide", "nsfw", "privacy", "content"],
  },
  {
    id: "content.trash",
    label: "settings.trashAuto",
    keywords: ["trash", "delete", "empty", "bin", "cleanup"],
  },
  {
    id: "appearance.background",
    label: "appearance.background",
    keywords: ["background", "wallpaper", "image", "dim", "look"],
  },
  {
    id: "integrations.mcp",
    label: "mcp.title",
    keywords: ["mcp", "claude", "cursor", "ai apps", "token", "port", "server", "integration"],
  },
  {
    id: "integrations.mcpAgent",
    label: "mcp.agentTitle",
    keywords: [
      "mcp",
      "agent",
      "client",
      "prompt",
      "codex",
      "claude",
      "cursor",
      "setup",
      "copy",
      "config",
      "hermes",
    ],
  },
  {
    id: "data.export",
    label: "data.export.what",
    keywords: [
      "export",
      "backup",
      "move",
      "transfer",
      "migrate",
      "computer",
      "device",
      "ecru file",
    ],
  },
  {
    id: "data.import",
    label: "data.import.what",
    keywords: ["import", "restore", "move", "transfer", "migrate", "merge", "ecru file"],
  },
  {
    id: "data.backups",
    label: "data.backups.what",
    keywords: ["backup", "restore", "undo import", "database"],
  },
  {
    id: "data.activity",
    label: "activity.settings.retention",
    keywords: ["activity", "history", "log", "jobs", "queue", "retention", "keep", "errors"],
  },
  {
    id: "data.activityClear",
    label: "activity.settings.clear",
    keywords: ["activity", "history", "log", "clear", "delete", "jobs"],
  },
  {
    id: "about.ffmpeg",
    label: "settings.ffmpeg",
    keywords: ["ffmpeg", "ffprobe", "video", "media", "preview"],
  },
  {
    id: "about.diagnostics",
    label: "diagnostics.export",
    keywords: ["log", "logs", "diagnostics", "bug", "support"],
  },
  {
    id: "about.router",
    label: "settings.router",
    keywords: ["router", "sidecar", "status", "ai-media-router"],
  },
  {
    id: "about.version",
    label: "about.updates",
    keywords: ["update", "version", "release", "license", "about"],
  },
  {
    id: "about.modelData",
    label: "about.modelData",
    keywords: ["model data", "notes", "picks", "recommended", "content filter", "meta", "update"],
  },
  {
    id: "about.support",
    label: "support.title",
    keywords: ["support", "donate", "donation", "ko-fi", "kofi", "coffee", "sponsor"],
  },
  { id: "about.help", label: "help.title", keywords: ["help", "faq", "question", "docs"] },
  {
    id: "about.shortcuts",
    label: "shortcuts.title",
    keywords: ["shortcut", "shortcuts", "keyboard", "hotkey", "keys"],
  },
];

export const categoryOf = (id: string): Category => {
  const c = id.split(".")[0] ?? "";
  return isCategory(c) ? c : "providers";
};

/** Settings whose label or keywords contain every word of `query`. */
export function findSettings(query: string, label: (k: TKey) => string): SettingEntry[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  return SETTINGS.filter((s) => {
    const hay = `${label(s.label)} ${s.keywords.join(" ")}`.toLowerCase();
    return words.every((w) => hay.includes(w));
  });
}

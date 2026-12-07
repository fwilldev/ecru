import type { AiAction, AiContext } from "../prompt-ai/prompts";
import type { RunHandlers } from "../prompt-ai/state";

const FIELD: Record<string, string[]> = {
  General: [
    "woman in her early thirties, Mediterranean, calm and confident",
    "man in his late forties, Scandinavian, weathered and warm",
    "woman in her mid twenties, East Asian, bright and curious",
    "man in his thirties, West African, poised and athletic",
  ],
  Face: [
    "oval face, almond-shaped green eyes, straight brows, narrow nose, full lips, olive skin",
    "square jaw, deep-set grey eyes, heavy brows, broad nose, thin lips, fair weathered skin",
    "heart-shaped face, round dark brown eyes, soft arched brows, small nose, freckled light skin",
    "high cheekbones, hooded hazel eyes, thick brows, aquiline nose, warm brown skin",
  ],
  Hair: [
    "shoulder-length dark brown hair, loose waves, middle part",
    "short platinum pixie cut, textured on top",
    "long straight black hair in a low ponytail",
    "close-cropped curly hair with a faded undercut",
  ],
  Body: [
    "athletic build, tall, long legs, defined shoulders",
    "slim build, average height, narrow shoulders",
    "broad and muscular, tall, strong arms",
    "curvy build, petite, soft proportions",
  ],
  "Distinctive features": [
    "light freckles across nose and cheeks",
    "thin scar through the left eyebrow",
    "small fine-line tattoo on the inner right wrist",
    "beauty mark above the upper lip",
  ],
  Outfit: [
    "charcoal wool overcoat, cream turtleneck, slim black trousers, brown leather boots",
    "faded denim jacket, white t-shirt, olive cargo pants, white sneakers",
    "tailored navy suit, light blue shirt, no tie, brown oxford shoes",
    "black leather biker jacket, grey hoodie, black jeans, combat boots",
  ],
};

const IDEAS = [
  {
    name: "Mara",
    general: "woman in her early thirties, Mediterranean, calm and confident",
    face: "oval face, almond-shaped green eyes, straight brows, full lips, olive skin",
    hair: "shoulder-length dark brown hair, loose waves",
    body: "athletic build, tall, long legs",
    features: "light freckles across the nose",
  },
  {
    name: "Ivo",
    general: "man in his late forties, Scandinavian, weathered and warm",
    face: "square jaw, deep-set grey eyes, heavy brows, fair weathered skin",
    hair: "short grey hair, trimmed grey beard",
    body: "broad build, tall, strong shoulders",
    features: "",
  },
  {
    name: "Ren",
    general: "woman in her mid twenties, East Asian, bright and curious",
    face: "heart-shaped face, round dark brown eyes, soft arched brows, small nose",
    hair: "long straight black hair in a low ponytail",
    body: "slim build, average height",
    features: "beauty mark above the upper lip",
  },
  {
    name: "Kofi",
    general: "man in his thirties, West African, poised and athletic",
    face: "high cheekbones, hooded hazel eyes, thick brows, warm brown skin",
    hair: "close-cropped curly hair with a faded undercut",
    body: "lean muscular build, tall",
    features: "thin scar through the left eyebrow",
  },
];

function answer(action: AiAction, ctx: AiContext): string {
  if (action === "characterField")
    return (FIELD[ctx.field ?? ""] ?? FIELD.General ?? []).join("\n");
  if (action === "characterSuggest") return JSON.stringify(IDEAS);
  return JSON.stringify({ ...IDEAS[0], name: undefined });
}

/**
 * Character Studio's prompt AI outside the desktop app (sample scenario, browser dev): canned
 * answers streamed in chunks, like `runStep` fakes images there.
 */
export function runSampleAi(action: AiAction, ctx: AiContext, h: RunHandlers): () => void {
  const text = answer(action, ctx);
  let at = 0;
  const timer = setInterval(() => {
    at = Math.min(text.length, at + 24);
    h.onText(text.slice(0, at));
    if (at >= text.length) {
      clearInterval(timer);
      h.onDone(text);
    }
  }, 40);
  return () => clearInterval(timer);
}

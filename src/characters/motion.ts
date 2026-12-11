import { buildInput, defaultValues } from "../catalog/input";
import { cheapestFirst, estimateCost } from "../catalog/price";
import type { CatalogModel, ImageRole } from "../catalog/types";
import type { CharacterImage, JobRequest } from "../core";
import { live, getState, slotsOf } from "../data/store";
import { characterTag } from "../data/trash";
import { ADULT_PROMPT, fillFromCharacter } from "./characters";
import { withCharacter } from "./phrase";

/** Motion presets: what the person does, and the start pose a start frame shows. Labels in en.json (`motion.preset.<id>`). */
export const MOTION_PRESETS = [
  {
    id: "talking",
    motion: "talks naturally to the camera with lively gestures and facial expressions",
    frame: "medium close-up, looking into the camera, about to speak",
  },
  {
    id: "walkToward",
    motion: "walks confidently towards the camera, smiling",
    frame: "full body, standing a few steps from the camera, facing it",
  },
  {
    id: "catwalk",
    motion: "does a runway catwalk towards the camera, stops and poses",
    frame: "full body, standing tall at the start of a walk, facing the camera",
  },
  {
    id: "dance",
    motion: "dances to an upbeat trending song, smooth rhythmic moves",
    frame: "full body, relaxed stance, smiling at the camera",
  },
  {
    id: "selfieWalk",
    motion:
      "walks while filming a selfie video, holding the phone at arm's length and chatting to it",
    frame: "selfie angle from arm's length, upper body, smiling into the lens",
  },
  {
    id: "unboxing",
    motion: "opens a box and presents the product to the camera with excitement",
    frame: "medium shot, holding a closed product box towards the camera",
  },
  {
    id: "gym",
    motion: "works out with dumbbells, focused and energetic",
    frame: "full body in a gym, holding dumbbells, ready to start",
  },
  {
    id: "turnAround",
    motion: "slowly turns around once to show the outfit, then poses for the camera",
    frame: "full body, standing and facing the camera",
  },
  {
    id: "wave",
    motion: "waves at the camera and smiles warmly",
    frame: "medium shot, facing the camera with a friendly smile",
  },
  {
    id: "cafe",
    motion: "sits at a café table, sips a coffee and smiles at the camera",
    frame: "seated at a café table holding a coffee cup, medium shot",
  },
  {
    id: "mirror",
    motion: "checks the outfit in a mirror, adjusts it and smiles",
    frame: "standing in front of a mirror, full body reflection visible",
  },
  {
    id: "hairFlip",
    motion: "flips the hair over the shoulder and gives a confident look",
    frame: "medium close-up, hair over the shoulders, looking at the camera",
  },
] as const;
export type MotionPresetId = (typeof MOTION_PRESETS)[number]["id"];

/** Scene shortcuts (labels in en.json `motion.scene.<id>`); the text is what the prompt gets. */
export const SCENES = [
  { id: "street", text: "a busy city street on a sunny day" },
  { id: "cafe", text: "a cozy café with warm light" },
  { id: "gym", text: "a bright modern gym" },
  { id: "beach", text: "a sandy beach at golden hour" },
  { id: "apartment", text: "a stylish bright apartment" },
  { id: "studio", text: "a clean photo studio with a plain backdrop" },
  { id: "park", text: "a green city park" },
  { id: "rooftop", text: "a rooftop terrace at sunset" },
] as const;

export const MOTION_RATIOS = ["9:16", "1:1", "16:9"] as const;

const orientation = (ratio: string) =>
  ratio === "9:16" ? "vertical" : ratio === "16:9" ? "horizontal" : "square";

const bare = (s: string) => s.trim().replace(/[.;,]+$/, "");

export interface MotionSpec {
  /** Preset motion text or the user's own. */
  motion: string;
  scene: string;
  ratio: string;
  /** The character's prompt phrase and, with an outfit, its clothing. */
  phrase: string;
  wear: string;
}

/** Video prompt: the motion, the scene and the character (phrase, clothing). */
export function motionPrompt(s: MotionSpec): string {
  const where = bare(s.scene) ? ` in ${bare(s.scene)}` : "";
  const base = `${orientation(s.ratio)} social media video: the person ${bare(s.motion) || "moves naturally"}${where}. Realistic motion, natural lighting, the same person throughout.`;
  const text = withCharacter(base[0]?.toUpperCase() + base.slice(1), s.phrase, s.wear);
  return `${text}${/[.!?]$/.test(text) ? "" : "."} ${ADULT_PROMPT}`;
}

/** Edit prompt for the start frame of an I2V video: the character placed in the scene. */
export function framePrompt(s: MotionSpec & { frame: string; who: string }): string {
  const wear = bare(s.wear) ? `, wearing ${bare(s.wear)}` : "";
  const where = bare(s.scene) ? ` in ${bare(s.scene)}` : "";
  const pose = bare(s.frame) ? `, ${bare(s.frame)}` : "";
  return `Photo of the same person as in the reference images (identical face, hair, skin tone and build): ${bare(s.who) || "the person"}${wear}${where}${pose}, ${orientation(s.ratio)} smartphone photo, natural light, photorealistic. ${ADULT_PROMPT}`;
}

/** Video models that start from images: references directly (R2V) or a start frame (I2V). */
export function motionModels(catalog: CatalogModel[]): CatalogModel[] {
  const list = catalog.filter(
    (m) =>
      m.modality === "video" &&
      (m.tasks.includes("r2v") || m.tasks.includes("i2v")) &&
      (m.media.images ?? []).some((s) => s.max > 0),
  );
  return cheapestFirst(list).sort(
    (a, b) => Number(b.tasks.includes("r2v")) - Number(a.tasks.includes("r2v")),
  );
}

/** The model can copy motion from a video (a video input next to the images). */
export const takesDrivingVideo = (m: CatalogModel) => (m.media.videos ?? []).some((s) => s.max > 0);

export interface MotionJob {
  model: CatalogModel;
  prompt: string;
  ratio: string;
  /** Character images; with `frame` the start frame goes first and these fill the reference slots. */
  images: CharacterImage[];
  outfit?: string;
  /** I2V: library id of the start frame. Without it the character images go in directly (R2V). */
  frame?: string;
  video?: string;
}

/** Images per slot for a motion job: start frame first, then the character set. */
export function motionImages(j: MotionJob): { assetId: string; role: ImageRole; field: string }[] {
  const task = j.frame ? "i2v" : "r2v";
  const slots = slotsOf(j.model, task).filter((s) => s.role !== "mask" && s.role !== "video");
  const filled = fillFromCharacter(slots, j.images, task, [], j.outfit);
  if (j.frame) {
    const at = Math.max(
      0,
      slots.findIndex((s) => s.role === "first"),
    );
    const dup = filled.indexOf(j.frame);
    if (dup >= 0) filled[dup] = null;
    filled[at] = j.frame;
  }
  return slots.flatMap((s, i) => {
    const id = filled[i];
    return id && s.role !== "mask" && s.role !== "video"
      ? [{ assetId: id, role: s.role, field: s.field }]
      : [];
  });
}

export function motionInput(j: MotionJob): Record<string, unknown> {
  const values = defaultValues(j.model);
  const aspect = j.model.controls.find((c) => c.kind === "aspect_ratio");
  if (aspect?.kind === "aspect_ratio" && aspect.options.includes(j.ratio))
    values[aspect.field] = j.ratio;
  return buildInput(j.model, {
    prompt: j.prompt,
    values,
    snippets: [],
    images: motionImages(j),
    videos: j.video && takesDrivingVideo(j.model) ? [j.video] : [],
    loras: [],
  });
}

export const motionEstimate = (j: MotionJob) => estimateCost(j.model, motionInput(j), 1);

/** Submits the video through the Composer's preflight, budget and job path; tagged with the character. */
export async function runMotion(j: MotionJob, character: string): Promise<string[]> {
  const input = motionInput(j);
  const req: JobRequest = {
    provider: j.model.provider,
    model: j.model.model,
    input,
    estimatedCostUsd:
      (await live.quote(j.model, input)) ?? estimateCost(j.model, input, 1)?.totalUsd ?? null,
    project: getState().project,
    threads: motionImages(j).map((i) => ({
      sourceAssetId: i.assetId,
      role: i.role,
      slotField: i.field,
    })),
  };
  return live.run(req, 1, undefined, characterTag(character) || undefined);
}

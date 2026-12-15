import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import {
  Copy,
  Download,
  Film,
  Image,
  ImagePlus,
  Images,
  RotateCcw,
  Search,
  Sparkles,
  Trash2,
  WandSparkles,
  Wrench,
} from "lucide-react";
import {
  Badge,
  Button,
  Checkbox,
  ContentLabel,
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
  Dialog,
  DialogClose,
  EmptyState,
  Field,
  IconButton,
  Input,
  Kbd,
  Menu,
  MenuCheckboxItem,
  MenuContent,
  MenuItem,
  MenuLabel,
  MenuSeparator,
  MenuTrigger,
  ModelPicker,
  ModelSelect,
  TextModelPicker,
  PanelHeader,
  Popover,
  RadioGroup,
  ScrollArea,
  Section,
  Segmented,
  Select,
  Skeleton,
  Slider,
  StatusDot,
  Switch,
  Tabs,
  Tag,
  Textarea,
  ToastPreview,
  Tooltip,
  toast,
  type ModelOption,
} from "../../components";
import "./components-page.css";
import { useStudio } from "../../data/store";
import { Lightbox } from "../references/common";

// Sample catalog data for the overview only; names are props, not UI copy.
const MODELS: ModelOption[] = [
  {
    id: "wan-2.5-i2v",
    name: "Wan 2.5 I2V",
    family: "Wan",
    mark: "WAN",
    sub: "image to video · up to 10 s",
    providers: [
      { id: "spicy", name: "SpicyAPI", price: "$0.050/s", content: "permissive", cheapest: true },
      { id: "nano", name: "NanoGPT", price: "$0.056/s", content: "filtered" },
      { id: "or", name: "OpenRouter", price: "$0.060/s", content: "filtered" },
    ],
  },
  {
    id: "kling-2.5",
    name: "Kling 2.5 Turbo Pro",
    family: "Kling",
    mark: "KL",
    sub: "image to video · 5 or 10 s",
    providers: [{ id: "spicy", name: "SpicyAPI", price: "$0.070/s", content: "filtered" }],
  },
  {
    id: "seedream-4",
    name: "Seedream 4",
    family: "Seedream",
    mark: "SD",
    sub: "text to image · up to 4K",
    providers: [{ id: "spicy", name: "SpicyAPI", price: "$0.030", content: "explicit" }],
  },
];

// Text-model sample: several makers, a priced provider and a plan, a tool-less model, long names.
const TEXT_PROVIDERS = [
  { id: "openrouter", name: "OpenRouter" },
  { id: "claude-code", name: "Claude (plan)", auth: "oauth" },
  { id: "ollama", name: "Ollama", local: true },
];
const TEXT_MODELS = {
  openrouter: [
    {
      id: "anthropic/claude-sonnet-5.5",
      name: "Claude Sonnet 5.5",
      vision: true,
      tools: true,
      reasoning: true,
      price: [3e-6, 15e-6] as [number, number],
    },
    {
      id: "anthropic/claude-haiku-5.5",
      name: "Claude Haiku 5.5",
      vision: true,
      tools: true,
      price: [1e-6, 5e-6] as [number, number],
    },
    {
      id: "deepseek/deepseek-v4.1-flash",
      name: "DeepSeek V4.1 Flash",
      tools: true,
      reasoning: true,
      context: 1_048_576,
      filled: ["context"],
      price: [0.28e-6, 0.42e-6] as [number, number],
    },
    {
      id: "google/gemini-3.5-flash-preview-thinking-experimental-long-context",
      name: "Gemini 3.5 Flash Preview (thinking, experimental, long context window)",
      vision: true,
      tools: true,
      reasoning: true,
      price: [0.075e-6, 0.3e-6] as [number, number],
    },
    {
      id: "meta-llama/llama-4-instruct:free",
      name: "Llama 4 Instruct (free)",
      tools: false,
      price: [0, 0] as [number, number],
    },
    { id: "gpt-5.5", name: "GPT-5.5", vision: true, tools: null, price: null },
    // Flags the provider left open, filled by the core from models.dev.
    {
      id: "moonshotai/kimi-k3",
      name: "Kimi K3",
      vision: true,
      tools: true,
      reasoning: true,
      context: 262_144,
      filled: ["vision", "tools", "context"],
      price: [0.6e-6, 2.5e-6] as [number, number],
    },
    { id: "tiny-instruct-7b", name: "Tiny Instruct 7B", tools: false },
  ],
  "claude-code": [
    { id: "opus", name: "Claude Opus", vision: true, tools: true, reasoning: true },
    { id: "sonnet", name: "Claude Sonnet", vision: true, tools: true, reasoning: true },
  ],
  ollama: [
    { id: "qwen3-vl:8b", name: "qwen3-vl:8b", vision: true, tools: true },
    { id: "llama3.2:3b", name: "llama3.2:3b", tools: null },
  ],
};

// ModelSelect sample: Elo, from-prices, one provider with two endpoints of a model.
const elo = (value: number) => ({ value, title: `Elo ${value}` });
const SELECT_MODELS: ModelOption[] = [
  {
    family: "Seedream",
    mark: "SD",
    sub: "text to image · edit",
    id: "seedream-5.5",
    name: "Seedream 5.5",
    elo: elo(1157),
    from: "$0.020/img",
    fromUsd: 0.02,
    providers: [
      {
        id: "n1",
        name: "NanoGPT · bytedance/seedream-v5.5",
        provider: "NanoGPT",
        price: "$0.020/img",
        content: "filtered",
        cheapest: true,
      },
      {
        id: "s1",
        name: "SpicyAPI",
        provider: "SpicyAPI",
        price: "$0.020/img",
        content: "filtered",
      },
      {
        id: "n2",
        name: "NanoGPT · bytedance/seedream/v5.5/edit",
        provider: "NanoGPT",
        price: "$0.028/img",
        content: "filtered",
      },
      {
        id: "o1",
        name: "OpenRouter",
        provider: "OpenRouter",
        price: "$0.030/img",
        content: "filtered",
      },
    ],
  },
  {
    family: "Seedream",
    mark: "SD",
    sub: "text to image · edit",
    id: "seedream-5.0-pro",
    name: "Seedream 5.0 Pro Layer Decomposition Extended",
    elo: elo(1136),
    from: "$0.036/img",
    fromUsd: 0.036,
    providers: [
      {
        id: "s2",
        name: "SpicyAPI",
        provider: "SpicyAPI",
        price: "$0.036/img",
        content: "filtered",
      },
      { id: "n3", name: "NanoGPT", provider: "NanoGPT", price: "$0.045/img", content: "filtered" },
    ],
  },
  {
    mark: "FLX",
    sub: "text to image",
    id: "flux-2",
    name: "FLUX.2 Pro",
    family: "FLUX",
    // Arena ranked only a named variant: shown as "≤ 1102".
    elo: { ...elo(1102), upTo: true },
    from: "$0.030/img",
    fromUsd: 0.03,
    providers: [
      { id: "n4", name: "NanoGPT", provider: "NanoGPT", price: "$0.030/img", content: "filtered" },
    ],
  },
];

const ROWS = Array.from({ length: 16 }, (_, i) => `asset_${String(i + 1).padStart(4, "0")}`);

function State({ label, children, wide }: { label: string; children: ReactNode; wide?: boolean }) {
  return (
    <div className={wide ? "dc-cell dc-wide" : "dc-cell"}>
      <span className="t-mono fg-3">{label}</span>
      <div className="dc-demo">{children}</div>
    </div>
  );
}

function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="dc-group">
      <h2 className="t-label">{title}</h2>
      <div className="dc-grid">{children}</div>
    </section>
  );
}

export default function ComponentsPage() {
  const { t } = useTranslation();
  const [seg, setSeg] = useState("video");
  const [task, setTask] = useState("i2v");
  const [slider, setSlider] = useState(7.5);
  const [check, setCheck] = useState(true);
  const [sw, setSw] = useState(true);
  const [radio, setRadio] = useState("16:9");
  const [model, setModel] = useState("wan-2.5-i2v");
  const [prov, setProv] = useState("spicy");
  const [offer, setOffer] = useState("n1");
  const [text, setText] = useState({
    providerId: "openrouter",
    model: "deepseek/deepseek-v4.1-flash",
  });
  const [dialog, setDialog] = useState(false);
  const lightboxIds = useStudio((s) => s.assets)
    .filter((a) => a.kind === "image" && a.status === "done")
    .slice(0, 3)
    .map((a) => a.id);
  const [lightbox, setLightbox] = useState<string | null>(null);
  const [lineage, setLineage] = useState(false);

  const st = {
    def: t("dev.state.default"),
    hover: t("dev.state.hover"),
    active: t("dev.state.active"),
    focus: t("dev.state.focus"),
    disabled: t("dev.state.disabled"),
    loading: t("dev.state.loading"),
    empty: t("dev.state.empty"),
    error: t("dev.state.error"),
    on: t("dev.state.on"),
    off: t("dev.state.off"),
    mixed: t("dev.state.mixed"),
    open: t("dev.state.open"),
  };

  return (
    <div className="page">
      <PanelHeader title={t("dev.components")} meta={t("dev.overviewMeta")} />
      <ScrollArea className="page-body">
        <div className="dc">
          <Group title={t("dev.g.type")}>
            <State label="t-big 32/40" wide>
              <span className="t-big">{t("dev.sample.headline")}</span>
            </State>
            <State label="t-page 20/28">
              <span className="t-page">{t("nav.library")}</span>
            </State>
            <State label="t-panel 16/24">
              <span className="t-panel">{t("studio.composer")}</span>
            </State>
            <State label="t-strong 14/20">
              <span className="t-strong">{t("dev.sample.model")}</span>
            </State>
            <State label="base 13/20">
              <span>{t("dev.sample.body")}</span>
            </State>
            <State label="t-meta 12/16">
              <span className="t-meta fg-2">{t("dev.sample.meta")}</span>
            </State>
            <State label="t-label 11/16">
              <span className="t-label">{t("dev.sample.label")}</span>
            </State>
            <State label="t-mono 12/16">
              <span className="t-mono">{t("dev.sample.mono")}</span>
            </State>
          </Group>

          <Group title={t("dev.g.color")}>
            {(
              [
                "bg-0",
                "bg-1",
                "bg-2",
                "fg",
                "fg-2",
                "fg-3",
                "fg-disabled",
                "line-strong",
                "ok",
                "warn",
                "err",
                "info",
              ] as const
            ).map((c) => (
              <State key={c} label={`--${c}`}>
                <span className="dc-swatch" style={{ background: `var(--${c})` }} />
              </State>
            ))}
          </Group>

          <Group title={t("dev.g.button")}>
            {(["primary", "secondary", "ghost", "danger"] as const).map((v) => (
              <div key={v} className="dc-row dc-wide">
                <span className="t-mono fg-3 dc-rowlabel">{v}</span>
                <State label={st.def}>
                  <Button variant={v}>{t("dev.sample.action")}</Button>
                </State>
                <State label={st.hover}>
                  <Button variant={v} className="is-hover">
                    {t("dev.sample.action")}
                  </Button>
                </State>
                <State label={st.active}>
                  <Button variant={v} className="is-active">
                    {t("dev.sample.action")}
                  </Button>
                </State>
                <State label={st.focus}>
                  <Button variant={v} className="is-focus">
                    {t("dev.sample.action")}
                  </Button>
                </State>
                <State label={st.disabled}>
                  <Button variant={v} disabled>
                    {t("dev.sample.action")}
                  </Button>
                </State>
                <State label={st.loading}>
                  <Button variant={v} loading>
                    {t("dev.sample.action")}
                  </Button>
                </State>
              </div>
            ))}
            <State label={t("dev.sample.large")} wide>
              <Button variant="primary" size="lg" block keys="mod+enter">
                {t("dev.sample.generate")}
              </Button>
            </State>
            <State label={t("dev.sample.withIcon")}>
              <Button icon={<WandSparkles />} variant="ghost" size="sm">
                {t("dev.sample.enhance")}
              </Button>
            </State>
            <State label={t("dev.sample.icon")}>
              <div className="dc-inline">
                <IconButton label={t("dev.sample.reset")} icon={<RotateCcw />} />
                <IconButton
                  label={t("dev.sample.reset")}
                  icon={<RotateCcw />}
                  className="is-hover"
                />
                <IconButton label={t("dev.sample.reset")} icon={<RotateCcw />} active />
                <IconButton
                  label={t("dev.sample.reset")}
                  icon={<RotateCcw />}
                  className="is-focus"
                />
                <IconButton label={t("dev.sample.reset")} icon={<RotateCcw />} disabled />
              </div>
            </State>
          </Group>

          <Group title={t("dev.g.input")}>
            <State label={st.def}>
              <Input placeholder={t("dev.sample.search")} icon={<Search />} />
            </State>
            <State label={st.hover}>
              <Input placeholder={t("dev.sample.search")} icon={<Search />} className="is-hover" />
            </State>
            <State label={st.focus}>
              <Input
                defaultValue={t("dev.sample.query")}
                icon={<Search />}
                className="is-focus-within"
              />
            </State>
            <State label={st.disabled}>
              <Input placeholder={t("dev.sample.search")} icon={<Search />} disabled />
            </State>
            <State label={st.loading}>
              <Input defaultValue={t("dev.sample.query")} icon={<Search />} loading />
            </State>
            <State label={st.error}>
              <Field label={t("dev.sample.seed")} error={t("dev.sample.seedError")}>
                {(id) => <Input id={id} mono defaultValue="-12" invalid />}
              </Field>
            </State>
            <State label={t("dev.sample.withField")}>
              <Field label={t("dev.sample.seed")} hint={t("dev.sample.seedHint")}>
                {(id) => (
                  <Input id={id} mono defaultValue="418820" trailing={<Kbd keys="mod+r" />} />
                )}
              </Field>
            </State>
            <State label={t("dev.sample.textarea")} wide>
              <Textarea
                defaultValue={t("dev.sample.prompt")}
                footer={
                  <>
                    <Button variant="ghost" size="sm" icon={<WandSparkles />}>
                      {t("dev.sample.enhance")}
                    </Button>
                    <span className="count t-mono">{t("dev.sample.count")}</span>
                  </>
                }
              />
            </State>
            <State label={`${t("dev.sample.textarea")} · ${st.error}`}>
              <Textarea placeholder={t("dev.sample.promptPlaceholder")} invalid />
            </State>
            <State label={`${t("dev.sample.textarea")} · ${st.disabled}`}>
              <Textarea placeholder={t("dev.sample.promptPlaceholder")} disabled />
            </State>
          </Group>

          <Group title={t("dev.g.select")}>
            <State label={st.def}>
              <Select
                aria-label={t("dev.sample.aspect")}
                defaultValue="16:9"
                options={[
                  { value: "16:9", label: "16:9" },
                  { value: "9:16", label: "9:16" },
                  { value: "1:1", label: "1:1" },
                  { value: "21:9", label: "21:9", disabled: true },
                ]}
              />
            </State>
            <State label={t("dev.sample.placeholder")}>
              <Select
                aria-label={t("dev.sample.aspect")}
                placeholder={t("dev.sample.choose")}
                options={[{ value: "a", label: "16:9" }]}
              />
            </State>
            <State label={st.error}>
              <Select
                aria-label={t("dev.sample.aspect")}
                placeholder={t("dev.sample.choose")}
                invalid
                options={[{ value: "a", label: "16:9" }]}
              />
            </State>
            <State label={st.disabled}>
              <Select
                aria-label={t("dev.sample.aspect")}
                defaultValue="a"
                disabled
                options={[{ value: "a", label: "16:9" }]}
              />
            </State>
            <State label={t("dev.sample.compact")}>
              <Select
                aria-label={t("dev.sample.aspect")}
                compact
                defaultValue="all"
                options={[
                  { value: "all", label: t("dev.sample.allTypes") },
                  { value: "img", label: t("dev.sample.images") },
                ]}
              />
            </State>
          </Group>

          <Group title={t("dev.g.picker")}>
            <State label={st.def} wide>
              <div className="dc-picker">
                <ModelPicker
                  models={MODELS}
                  value={model}
                  onValueChange={setModel}
                  provider={prov}
                  onProviderChange={setProv}
                />
              </div>
            </State>
            <State label={t("dev.sample.modelSelect")} wide>
              <div className="dc-picker">
                <ModelSelect
                  aria-label={t("dev.sample.modelSelect")}
                  models={SELECT_MODELS}
                  value={offer}
                  onValueChange={setOffer}
                  pinned={{ heading: t("characters.recommended"), values: ["seedream-5.5"] }}
                />
              </div>
            </State>
            <State label={t("dev.sample.textModel")} wide>
              <div className="dc-picker">
                <TextModelPicker
                  needsTools
                  aria-label={t("dev.sample.textModel")}
                  providers={TEXT_PROVIDERS}
                  models={TEXT_MODELS}
                  value={text}
                  onChange={setText}
                  onProviderChange={(id) =>
                    setText({
                      providerId: id,
                      model: TEXT_MODELS[id as keyof typeof TEXT_MODELS][0]?.id ?? "",
                    })
                  }
                  recommended="deepseek/deepseek-v4.1-flash"
                  onCapsSource={() => undefined}
                />
              </div>
            </State>
            <State label={st.loading}>
              <ModelPicker models={[]} state="loading" />
            </State>
            <State label={st.empty}>
              <ModelPicker models={[]} state="empty" />
            </State>
            <State label={st.error}>
              <ModelPicker models={[]} state="error" />
            </State>
          </Group>

          <Group title={t("dev.g.choice")}>
            <State label={t("dev.sample.slider")} wide>
              <Field label={t("dev.sample.guidance")}>
                {(id) => (
                  <Slider
                    id={id}
                    value={slider}
                    min={1}
                    max={20}
                    step={0.5}
                    onValueChange={setSlider}
                    format={(v) => v.toFixed(1)}
                  />
                )}
              </Field>
            </State>
            <State label={`${t("dev.sample.slider")} · ${st.disabled}`}>
              <Slider aria-label={t("dev.sample.guidance")} value={4} max={10} disabled />
            </State>
            <State label={t("dev.sample.checkbox")}>
              <div className="dc-stack">
                <Checkbox checked={check} onCheckedChange={setCheck} label={st.on} />
                <Checkbox checked={false} label={st.off} />
                <Checkbox checked="indeterminate" label={st.mixed} />
                <Checkbox checked disabled label={st.disabled} />
              </div>
            </State>
            <State label={t("dev.sample.switch")}>
              <div className="dc-stack">
                <Switch checked={sw} onCheckedChange={setSw} label={st.on} />
                <Switch checked={false} label={st.off} />
                <Switch checked={false} disabled label={st.disabled} />
                <Switch checked disabled label={`${st.on} · ${st.disabled}`} />
              </div>
            </State>
            <State label={t("dev.sample.radio")}>
              <RadioGroup
                aria-label={t("dev.sample.aspect")}
                value={radio}
                onValueChange={setRadio}
                options={[
                  { value: "16:9", label: "16:9" },
                  { value: "9:16", label: "9:16" },
                  { value: "1:1", label: "1:1", disabled: true },
                ]}
              />
            </State>
            <State label={t("dev.sample.segmented")} wide>
              <div className="dc-stack">
                <Segmented
                  aria-label={t("dev.sample.media")}
                  value={seg}
                  onValueChange={setSeg}
                  options={[
                    { value: "image", label: t("dev.sample.image"), icon: <Image /> },
                    { value: "video", label: t("dev.sample.video"), icon: <Film /> },
                  ]}
                />
                <Segmented
                  aria-label={t("dev.sample.task")}
                  mono
                  value={task}
                  onValueChange={setTask}
                  options={[
                    { value: "t2v", label: "T2V" },
                    { value: "i2v", label: "I2V" },
                    { value: "v2v", label: "V2V" },
                    { value: "lip", label: "Lipsync", disabled: true },
                  ]}
                />
              </div>
            </State>
          </Group>

          <Group title={t("dev.g.tabs")}>
            <State label={st.def} wide>
              <Tabs
                defaultValue="prompt"
                tabs={[
                  {
                    value: "prompt",
                    label: t("dev.sample.tabPrompt"),
                    content: t("dev.sample.body"),
                  },
                  {
                    value: "params",
                    label: t("dev.sample.tabParams"),
                    content: t("dev.sample.meta"),
                  },
                  { value: "file", label: t("dev.sample.tabFile"), content: null, disabled: true },
                ]}
              />
            </State>
          </Group>

          <Group title={t("dev.g.overlay")}>
            <State label={t("dev.sample.tooltip")}>
              <Tooltip content={t("dev.sample.generate")} keys="mod+enter" open side="right">
                <Button variant="primary">{t("dev.sample.generate")}</Button>
              </Tooltip>
            </State>
            <State label={t("dev.sample.dropdown")}>
              <Menu>
                <MenuTrigger asChild>
                  <Button>{t("dev.sample.openMenu")}</Button>
                </MenuTrigger>
                <MenuContent>
                  <MenuLabel>{t("dev.sample.asset")}</MenuLabel>
                  <MenuItem icon={<ImagePlus />} shortcut="palette">
                    {t("dev.sample.useAsRef")}
                  </MenuItem>
                  <MenuItem icon={<Copy />}>{t("dev.sample.remix")}</MenuItem>
                  <MenuItem icon={<Download />} disabled>
                    {t("dev.sample.download")}
                  </MenuItem>
                  <MenuCheckboxItem checked={lineage} onCheckedChange={setLineage}>
                    {t("dev.sample.lineage")}
                  </MenuCheckboxItem>
                  <MenuSeparator />
                  <MenuItem icon={<Trash2 />} danger>
                    {t("dev.sample.delete")}
                  </MenuItem>
                </MenuContent>
              </Menu>
            </State>
            <State label={t("dev.sample.context")}>
              <ContextMenu>
                <ContextMenuTrigger className="dc-context">
                  {t("dev.sample.rightClick")}
                </ContextMenuTrigger>
                <ContextMenuContent>
                  <ContextMenuItem icon={<ImagePlus />}>{t("dev.sample.useAsRef")}</ContextMenuItem>
                  <ContextMenuItem icon={<Wrench />} aux="×2">
                    {t("dev.sample.upscale")}
                  </ContextMenuItem>
                  <ContextMenuSeparator />
                  <ContextMenuItem icon={<Trash2 />} danger>
                    {t("dev.sample.delete")}
                  </ContextMenuItem>
                </ContextMenuContent>
              </ContextMenu>
            </State>
            <State label={t("dev.sample.dialog")}>
              <Dialog
                open={dialog}
                onOpenChange={setDialog}
                trigger={<Button>{t("dev.sample.openDialog")}</Button>}
                title={t("dev.sample.deleteTitle")}
                description={t("dev.sample.deleteBody")}
                footer={
                  <>
                    <DialogClose asChild>
                      <Button variant="ghost">{t("common.cancel")}</Button>
                    </DialogClose>
                    <Button variant="danger" icon={<Trash2 />} onClick={() => setDialog(false)}>
                      {t("dev.sample.delete")}
                    </Button>
                  </>
                }
              />
            </State>
            <State label={t("dev.sample.popover")}>
              <Popover trigger={<Button>{t("dev.sample.openPopover")}</Button>}>
                <div className="dc-stack">
                  <span className="t-label">{t("dev.sample.threads")}</span>
                  <span className="fg-2">{t("dev.sample.popoverBody")}</span>
                </div>
              </Popover>
            </State>
            <State label={t("dev.sample.lightbox")}>
              <Button onClick={() => setLightbox(lightboxIds[0] ?? null)}>
                {t("dev.sample.openLightbox")}
              </Button>
              <Lightbox
                open={!!lightbox}
                list={lightboxIds}
                id={lightbox ?? ""}
                onMove={setLightbox}
                onClose={() => setLightbox(null)}
              />
            </State>
            <State label={t("dev.sample.toast")}>
              <Button
                onClick={() =>
                  toast({
                    tone: "ok",
                    title: t("dev.sample.toastTitle"),
                    description: t("dev.sample.toastBody"),
                  })
                }
              >
                {t("dev.sample.showToast")}
              </Button>
            </State>
            <State label={t("dev.sample.toastTones")} wide>
              <ToastPreview
                list={[
                  {
                    tone: "ok",
                    title: t("dev.sample.toastTitle"),
                    description: t("dev.sample.toastBody"),
                  },
                  {
                    tone: "err",
                    title: t("dev.sample.toastErr"),
                    description: t("dev.sample.toastErrBody"),
                  },
                ]}
              />
            </State>
          </Group>

          <Group title={t("dev.g.display")}>
            <State label={t("dev.sample.badges")} wide>
              <div className="dc-inline">
                <Badge tone="ok">{t("dev.sample.ready")}</Badge>
                <Badge tone="warn">{t("dev.sample.lowBalance")}</Badge>
                <Badge tone="err">{t("dev.sample.failed")}</Badge>
                <Badge tone="info">{t("dev.sample.running")}</Badge>
                <Badge>{t("dev.sample.local")}</Badge>
              </div>
            </State>
            <State label={t("dev.sample.contentLabels")}>
              <div className="dc-inline">
                <ContentLabel level="filtered" />
                <ContentLabel level="permissive" />
                <ContentLabel level="explicit" />
              </div>
            </State>
            <State label={t("dev.sample.tagDot")}>
              <div className="dc-inline">
                <Tag>{t("picker.cheapest")}</Tag>
                <StatusDot tone="ok" />
                <StatusDot tone="warn" />
                <StatusDot tone="err" />
                <StatusDot />
              </div>
            </State>
            <State label={t("dev.sample.kbd")}>
              <div className="dc-inline">
                <Kbd shortcut="palette" />
                <Kbd shortcut="help" />
                <Kbd keys="mod+shift+enter" />
              </div>
            </State>
            <State label={t("dev.sample.skeleton")} wide>
              <div className="dc-skel">
                <Skeleton width={96} height={72} />
                <div>
                  <Skeleton text width="60%" />
                  <Skeleton text width="40%" />
                  <Skeleton text width="50%" />
                </div>
              </div>
            </State>
            <State label={t("dev.sample.scroll")}>
              <ScrollArea className="dc-scroll">
                <div className="dc-scroll-inner">
                  {ROWS.map((r) => (
                    <div key={r} className="dc-scroll-row t-mono">
                      {r}
                    </div>
                  ))}
                </div>
              </ScrollArea>
            </State>
          </Group>

          <Group title={t("dev.g.panel")}>
            <State label={t("dev.sample.panelHeader")} wide>
              <div className="dc-panel">
                <PanelHeader
                  title={t("studio.timeline")}
                  meta={t("dev.sample.timelineMeta")}
                  actions={
                    <>
                      <Switch
                        checked={lineage}
                        onCheckedChange={setLineage}
                        label={t("dev.sample.lineage")}
                      />
                      <IconButton label={t("dev.sample.threads")} icon={<Sparkles />} active />
                    </>
                  }
                />
                <Section
                  label={t("dev.sample.model")}
                  aux={<span className="t-mono">{t("dev.sample.modelCount")}</span>}
                >
                  <span className="fg-2">{t("dev.sample.body")}</span>
                </Section>
                <Section label={t("dev.sample.presets")} collapsible>
                  <span className="fg-2">{t("dev.sample.body")}</span>
                </Section>
                <Section
                  label={t("dev.sample.loras")}
                  collapsible
                  defaultOpen={false}
                  aux={<span className="t-mono">{0}</span>}
                />
              </div>
            </State>
          </Group>

          <Group title={t("dev.g.empty")}>
            <State label={st.empty} wide>
              <div className="dc-empty">
                <EmptyState
                  icon={<Images />}
                  title={t("library.emptyTitle")}
                  body={t("library.emptyBody")}
                  actions={<Button variant="primary">{t("common.openStudio")}</Button>}
                />
              </div>
            </State>
            <State label={`${st.empty} · ${t("dev.sample.compact")}`}>
              <EmptyState compact icon={<Sparkles />} title={t("studio.emptyTitle")} />
            </State>
            <State label={st.error}>
              <EmptyState
                compact
                error
                icon={<Wrench />}
                title={t("picker.errorTitle")}
                body={t("picker.errorBody")}
                actions={<Button size="sm">{t("common.retry")}</Button>}
              />
            </State>
          </Group>
        </div>
      </ScrollArea>
    </div>
  );
}

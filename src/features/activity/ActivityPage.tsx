import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import {
  ArrowLeft,
  Ban,
  ClipboardCopy,
  Copy,
  EyeOff,
  History,
  Layers,
  Link2,
  RotateCw,
  Search,
  SquarePen,
  Trash2,
  X,
} from "lucide-react";
import {
  Badge,
  Button,
  Dialog,
  EmptyState,
  IconButton,
  Input,
  PanelHeader,
  ScrollArea,
  Section,
  Select,
  cx,
  toast,
  type Tone,
} from "../../components";
import type { JobRequest } from "../../core";
import {
  KINDS,
  byDay,
  canCompose,
  canRetry,
  costText,
  diagnosticsText,
  elapsedOf,
  formatDuration,
  isActive,
  matches,
  prettyJson,
  statusLine,
  stepGroups,
  stepLabel,
  titleOf,
  type Activity,
  type ActivityDetail,
  type ActivityFilter,
  type StateFilter,
} from "../../data/activity";
import { activityApi } from "../../data/activity-log";
import { actions, useBlurred, useStudio } from "../../data/store";
import { PROVIDERS } from "../../data/catalog";
import { navigate } from "../../shell/routes";
import i18n, { type TKey } from "../../i18n";
import { thumbOf } from "../references/common";
import { Fraction, ProjectChip, StateIcon, useModelName, useNow } from "./common";

const ALL = "all";
const SEARCH_MS = 250;

const TONE: Partial<Record<Activity["state"], Tone>> = {
  done: "ok",
  failed: "err",
  queued: "warn",
  preparing: "warn",
  running: "info",
};

const clock = (ts: number) =>
  new Date(ts).toLocaleTimeString(undefined, {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
const stamp = (ts: number) =>
  new Date(ts).toLocaleString(undefined, {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });

function copy(text: string, ok: string, failed: string) {
  navigator.clipboard.writeText(text).then(
    () => toast({ tone: "ok", title: ok }),
    (e: unknown) => toast({ tone: "err", title: failed, description: String(e) }),
  );
}

/**
 * The activity history (docs/activity.md): filters, the list grouped by day and paged with
 * "Load more" on the left, one entry's steps, error, request and trace on the right. A narrow
 * window shows one side at a time.
 */
export function ActivityPage() {
  const { t } = useTranslation();
  const list = useStudio((s) => s.activities);
  const filter = useStudio((s) => s.activityFilter);
  const selectedId = useStudio((s) => s.activitySelected);
  const selected = list.find((a) => a.id === selectedId) ?? null;

  useEffect(() => void actions.loadActivity(), []);
  // Failures that arrive while the page is open are seen right away.
  useEffect(() => actions.markActivitySeen(), [list]);

  return (
    <div className="page act-page" data-detail={selected ? "1" : undefined}>
      <PanelHeader title={t("activity.title")} />
      <div className="act-split">
        <ActivityList list={list} filter={filter} selected={selectedId} />
        <section className="act-main">
          {selected ? (
            <Detail key={selected.id} a={selected} />
          ) : (
            <EmptyState
              icon={<History />}
              title={t("activity.pickTitle")}
              body={t("activity.pickBody")}
            />
          )}
        </section>
      </div>
    </div>
  );
}

function ActivityList({
  list,
  filter,
  selected,
}: {
  list: Activity[];
  filter: ActivityFilter;
  selected: string | null;
}) {
  const { t } = useTranslation();
  const load = useStudio((s) => s.activityLoad);
  const more = useStudio((s) => s.activityMore);
  const projects = useStudio((s) => s.projects);
  const shown = useMemo(() => list.filter((a) => matches(a, filter)), [list, filter]);
  const now = useNow(shown.some(isActive));
  const groups = useMemo(() => byDay(shown, now), [shown, now]);
  const name = useModelName();
  const [q, setQ] = useState(filter.search);
  useEffect(() => {
    if (q === filter.search) return;
    const id = setTimeout(() => actions.setActivityFilter({ search: q }), SEARCH_MS);
    return () => clearTimeout(id);
  }, [q, filter.search]);

  const providers = useMemo(
    () => [...new Set(list.flatMap((a) => (a.provider ? [a.provider] : [])))].sort(),
    [list],
  );
  const projectNames = useMemo(
    () =>
      [
        ...new Set([
          ...projects.map((p) => p.name),
          ...list.flatMap((a) => (a.project ? [a.project] : [])),
        ]),
      ].sort(),
    [projects, list],
  );
  const filtered =
    filter.state !== "all" || !!filter.kind || !!filter.provider || !!filter.project || !!q;
  const states: StateFilter[] = ["all", "active", "failed", "done"];
  const pick = (v: string) => (v === ALL ? "" : v);

  return (
    <aside className="act-side">
      <div className="act-filters">
        <Input
          icon={<Search aria-hidden />}
          placeholder={t("activity.filter.search")}
          aria-label={t("activity.filter.search")}
          value={q}
          onChange={(e) => setQ(e.target.value)}
          trailing={
            q && (
              <button
                type="button"
                className="input-clear"
                aria-label={t("activity.filter.clearSearch")}
                onClick={() => setQ("")}
              >
                <X aria-hidden />
              </button>
            )
          }
        />
        <div className="act-filter-row">
          <Select
            compact
            aria-label={t("activity.filter.state")}
            value={filter.state}
            onValueChange={(v) => actions.setActivityFilter({ state: v as StateFilter })}
            options={states.map((s) => ({
              value: s,
              label: t(
                `activity.filter.state${s === "all" ? "All" : s === "active" ? "Active" : s === "failed" ? "Failed" : "Done"}`,
              ),
            }))}
          />
          <Select
            compact
            aria-label={t("activity.filter.kind")}
            value={filter.kind || ALL}
            onValueChange={(v) =>
              actions.setActivityFilter({ kind: pick(v) as ActivityFilter["kind"] })
            }
            options={[
              { value: ALL, label: t("activity.filter.kindAll") },
              ...KINDS.map((k) => ({ value: k, label: t(`activity.kind.${k}`) })),
            ]}
          />
          <Select
            compact
            aria-label={t("activity.filter.provider")}
            value={filter.provider || ALL}
            onValueChange={(v) => actions.setActivityFilter({ provider: pick(v) })}
            options={[
              { value: ALL, label: t("activity.filter.providerAll") },
              ...providers.map((p) => ({ value: p, label: PROVIDERS[p] ?? p })),
            ]}
          />
          <Select
            compact
            aria-label={t("activity.filter.project")}
            value={filter.project || ALL}
            onValueChange={(v) => actions.setActivityFilter({ project: pick(v) })}
            options={[
              { value: ALL, label: t("activity.filter.projectAll") },
              ...projectNames.map((p) => ({ value: p, label: p })),
            ]}
          />
        </div>
      </div>
      <ScrollArea className="act-list">
        {!shown.length ? (
          load === "loading" ? (
            <p className="act-note t-meta fg-3">{t("activity.loading")}</p>
          ) : load === "error" ? (
            <EmptyState
              compact
              error
              icon={<History />}
              title={t("activity.loadFailed")}
              actions={
                <Button size="sm" onClick={() => void actions.loadActivity()}>
                  {t("common.retry")}
                </Button>
              }
            />
          ) : filtered ? (
            <EmptyState
              compact
              icon={<Search />}
              title={t("activity.noMatchTitle")}
              body={t("activity.noMatchBody")}
              actions={
                <Button
                  size="sm"
                  onClick={() => {
                    setQ("");
                    actions.setActivityFilter({
                      state: "all",
                      kind: "",
                      provider: "",
                      project: "",
                      search: "",
                    });
                  }}
                >
                  {t("activity.resetFilters")}
                </Button>
              }
            />
          ) : (
            <EmptyState
              compact
              icon={<History />}
              title={t("activity.emptyTitle")}
              body={t("activity.emptyBody")}
            />
          )
        ) : (
          <>
            {groups.map((g) => (
              <div key={g.day} className="act-day">
                <p className="t-label act-day-head">{g.label}</p>
                <ul aria-label={g.label}>
                  {g.items.map((a) => (
                    <li key={a.id}>
                      <button
                        type="button"
                        className={cx("act-item", a.id === selected && "is-active")}
                        aria-current={a.id === selected || undefined}
                        data-state={a.state}
                        onClick={() => actions.selectActivity(a.id)}
                      >
                        <StateIcon state={a.state} />
                        <span className="act-item-text">
                          <span className="act-title">
                            <span className="t-strong">{titleOf(a, name)}</span>
                            <ProjectChip a={a} />
                          </span>
                          <span
                            className={cx(
                              "t-mono t-meta",
                              a.state === "failed" ? "fg-err" : "fg-3",
                            )}
                          >
                            {statusLine(a)}
                          </span>
                        </span>
                        <span className="act-item-aux t-mono t-meta fg-3">
                          <span>{clock(a.createdAt)}</span>
                          <span>{formatDuration(elapsedOf(a, now))}</span>
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
            <div className="act-more">
              {more ? (
                <Button
                  size="sm"
                  loading={load === "loading"}
                  onClick={() => void actions.loadMoreActivity()}
                >
                  {t("activity.loadMore")}
                </Button>
              ) : null}
            </div>
          </>
        )}
      </ScrollArea>
    </aside>
  );
}

function Detail({ a }: { a: Activity }) {
  const { t } = useTranslation();
  const name = useModelName();
  const now = useNow(isActive(a));
  const [detail, setDetail] = useState<ActivityDetail | null>(null);
  const [failed, setFailed] = useState(false);
  const [deleting, setDeleting] = useState(false);

  useEffect(() => {
    let stale = false;
    activityApi()
      .get(a.id)
      .then(
        (d) => {
          if (stale) return;
          setDetail(d);
          setFailed(false);
        },
        () => {
          if (!stale) setFailed(true);
        },
      );
    return () => {
      stale = true;
    };
  }, [a.id, a.updatedAt]);

  const full: ActivityDetail = { ...detail, ...a };
  const title = titleOf(a, name);
  const active = isActive(a);
  const failedStep = a.errorStep
    ? [...a.steps].reverse().find((s) => s.key === a.errorStep)
    : undefined;

  const meta: [string, ReactNode][] = [
    [t("activity.detail.kind"), t(`activity.kind.${a.kind}`)],
    [t("activity.detail.source"), t(`activity.source.${a.source}`)],
    [t("activity.detail.project"), a.project ?? t("activity.noProject")],
    ...(a.provider
      ? [[t("activity.detail.provider"), PROVIDERS[a.provider] ?? a.provider] as [string, string]]
      : []),
    ...(a.model ? [[t("activity.detail.model"), a.model] as [string, string]] : []),
    [t("activity.detail.started"), stamp(a.createdAt)],
    ...(a.finishedAt
      ? [[t("activity.detail.ended"), stamp(a.finishedAt)] as [string, string]]
      : []),
    [t("activity.detail.duration"), formatDuration(elapsedOf(a, now))],
    ...(costText(a) ? [[t("activity.detail.cost"), costText(a)] as [string, string]] : []),
    ...(a.count > 1 || a.jobIds.length > 1
      ? [
          [
            t("activity.detail.jobs"),
            t("activity.detail.jobsValue", { done: a.jobIds.length, count: a.count }),
          ] as [string, string],
        ]
      : []),
  ];

  return (
    <ScrollArea className="act-detail">
      <div className="act-detail-body">
        <div className="act-detail-head">
          <IconButton
            className="act-back"
            label={t("activity.back")}
            icon={<ArrowLeft />}
            onClick={() => actions.selectActivity(null)}
          />
          <StateIcon state={a.state} />
          <h2 className="t-panel act-detail-title">{title}</h2>
          <Badge tone={TONE[a.state]}>{t(`activity.state.${a.state}`)}</Badge>
          <ProjectChip a={a} />
          {a.dismissed && <span className="t-meta fg-3">{t("activity.detail.dismissed")}</span>}
        </div>
        <dl className="act-meta-grid">
          {meta.map(([k, v]) => (
            <div key={k}>
              <dt className="t-label">{k}</dt>
              <dd className="t-mono">{v}</dd>
            </div>
          ))}
        </dl>
        <div className="act-actions">
          <Button
            size="sm"
            icon={<ClipboardCopy />}
            onClick={() =>
              copy(
                diagnosticsText(full, name),
                t("activity.detail.copied"),
                t("activity.detail.copyFailed"),
              )
            }
          >
            {t("activity.action.copyDiagnostics")}
          </Button>
          {canRetry(a) && (
            <Button size="sm" icon={<RotateCw />} onClick={() => void actions.retryActivity(a.id)}>
              {t("activity.action.retry")}
            </Button>
          )}
          {canCompose(a) && (
            <Button
              size="sm"
              icon={<SquarePen />}
              onClick={() => void actions.activityToComposer(a.id)}
            >
              {t("activity.action.composer")}
            </Button>
          )}
          {active && (
            <Button size="sm" icon={<Ban />} onClick={() => void actions.cancelActivity(a.id)}>
              {t("activity.action.cancel")}
            </Button>
          )}
          {!active && !a.dismissed && (
            <Button
              size="sm"
              variant="ghost"
              icon={<EyeOff />}
              onClick={() => void actions.dismissActivity([a.id])}
            >
              {t("activity.action.dismiss")}
            </Button>
          )}
          {!active && (
            <Button size="sm" variant="ghost" icon={<Trash2 />} onClick={() => setDeleting(true)}>
              {t("activity.action.delete")}
            </Button>
          )}
        </div>

        {a.error && (
          <div className="act-error" role="alert">
            <p className="t-label">
              {failedStep
                ? t("activity.detail.failedAt", { step: stepLabel(failedStep) })
                : t("activity.detail.error")}
            </p>
            <pre className="t-mono">{a.error}</pre>
          </div>
        )}

        <Section label={t("activity.detail.steps")}>
          <Steps a={a} now={now} failedStep={failedStep} />
        </Section>

        <RequestSummary request={detail?.request} />

        {a.outputs.length > 0 && (
          <Section label={t("activity.detail.outputs")}>
            <div className="act-thumbs">
              {a.outputs.map((id) => (
                <AssetThumb
                  key={id}
                  id={id}
                  label={t("activity.detail.openOutput")}
                  onOpen={() => void actions.openInStudio(id)}
                />
              ))}
            </div>
          </Section>
        )}

        {(a.links?.trainingId || a.links?.loraId || a.links?.chainRunId) && (
          <Section label={t("activity.detail.links")}>
            <div className="act-actions">
              {(a.links.trainingId || a.links.loraId) && (
                <Button size="sm" icon={<Layers />} onClick={() => navigate("loras")}>
                  {t("activity.detail.openLoras")}
                </Button>
              )}
              {a.links.chainRunId && (
                <Button size="sm" icon={<Link2 />} onClick={() => actions.openTool("chains", [])}>
                  {t("activity.detail.openChains")}
                </Button>
              )}
            </div>
          </Section>
        )}

        <Section label={t("activity.detail.technical")} collapsible defaultOpen={false}>
          {failed && <p className="fg-err t-meta">{t("activity.detail.loadFailed")}</p>}
          <Json title={t("activity.detail.requestJson")} value={detail?.request} />
          {detail?.trace?.length ? (
            <Json title={t("activity.detail.trace")} value={detail.trace} />
          ) : (
            <p className="t-meta fg-3">{t("activity.detail.noTrace")}</p>
          )}
        </Section>
      </div>
      <Dialog
        open={deleting}
        onOpenChange={setDeleting}
        title={t("activity.deleteTitle")}
        description={t("activity.deleteBody")}
        footer={
          <>
            <Button variant="ghost" data-autofocus onClick={() => setDeleting(false)}>
              {t("common.cancel")}
            </Button>
            <Button
              variant="danger"
              onClick={() => {
                setDeleting(false);
                void actions.deleteActivity([a.id]);
              }}
            >
              {t("activity.action.delete")}
            </Button>
          </>
        }
      />
    </ScrollArea>
  );
}

function Steps({
  a,
  now,
  failedStep,
}: {
  a: Activity;
  now: number;
  failedStep?: Activity["steps"][number];
}) {
  const { t } = useTranslation();
  const groups = stepGroups(a);
  if (!groups.length) return <p className="t-meta fg-3">{t("activity.detail.noSteps")}</p>;
  return (
    <div className="act-steps">
      {groups.map((g) => (
        <div key={g.jobId ?? "shared"} className="act-step-group">
          {(groups.length > 1 || g.jobId) && (
            <p className="t-label act-step-group-head">
              {g.jobId ? t("activity.detail.job", { n: g.index }) : t("activity.detail.shared")}
              {g.jobId && <span className="t-mono fg-3">{g.jobId}</span>}
            </p>
          )}
          <ol>
            {g.steps.map((s, i) => (
              <li
                key={`${s.key}-${s.startedAt}-${i}`}
                className={cx(
                  "act-step",
                  (s === failedStep || s.state === "failed") && "is-failed",
                )}
                data-state={s.state}
              >
                <StateIcon state={s.state} />
                <div className="act-step-text">
                  <span>{stepLabel(s)}</span>
                  <Fraction value={s.state === "running" ? s.fraction : null} />
                  {s.detail && s.detail !== stepLabel(s) && (
                    <span className="t-mono t-meta fg-3 act-step-detail">{s.detail}</span>
                  )}
                </div>
                <span className="t-mono t-meta fg-3 act-step-time">
                  <span>{clock(s.startedAt)}</span>
                  <span>
                    {formatDuration(
                      (s.endedAt ?? (s.state === "running" ? now : s.startedAt)) - s.startedAt,
                    )}
                  </span>
                  {s.fraction !== null && s.fraction !== undefined && (
                    <span>{t("data.percent", { value: Math.round(s.fraction * 100) })}</span>
                  )}
                </span>
              </li>
            ))}
          </ol>
        </div>
      ))}
    </div>
  );
}

const asJob = (r: unknown): Partial<JobRequest> | null =>
  r && typeof r === "object" && "input" in r ? (r as Partial<JobRequest>) : null;

/** Prompt, main values, reference thumbnails and LoRAs of a job request; other requests as values. */
function RequestSummary({ request }: { request: unknown }) {
  const { t } = useTranslation();
  if (!request || typeof request !== "object") return null;
  const job = asJob(request);
  const input = (job?.input ?? request) as Record<string, unknown>;
  const prompt = typeof input.prompt === "string" ? input.prompt : null;
  const params = Object.entries(input).filter(
    ([k, v]) =>
      k !== "prompt" &&
      !/key|token|secret|password|authorization/i.test(k) &&
      (typeof v === "string" || typeof v === "number" || typeof v === "boolean") &&
      String(v).length < 120,
  );
  const refs = job?.threads ?? [];
  const loras = job?.loras ?? [];
  if (!prompt && !params.length && !refs.length && !loras.length) return null;
  return (
    <Section label={t("activity.detail.request")}>
      <div className="act-request">
        {prompt && (
          <div>
            <p className="t-label">{t("activity.detail.prompt")}</p>
            <p className="act-prompt">{prompt}</p>
          </div>
        )}
        {params.length > 0 && (
          <div>
            <p className="t-label">{t("activity.detail.params")}</p>
            <dl className="act-params">
              {params.slice(0, 16).map(([k, v]) => (
                <div key={k}>
                  <dt className="t-mono fg-3">{k}</dt>
                  <dd className="t-mono">{String(v)}</dd>
                </div>
              ))}
            </dl>
          </div>
        )}
        {refs.length > 0 && (
          <div>
            <p className="t-label">{t("activity.detail.refs")}</p>
            <div className="act-thumbs">
              {refs.map((r, i) => (
                <AssetThumb
                  key={`${r.sourceAssetId}-${i}`}
                  id={r.sourceAssetId}
                  caption={i18n.exists(`roles.${r.role}`) ? t(`roles.${r.role}` as TKey) : r.role}
                />
              ))}
            </div>
          </div>
        )}
        {loras.length > 0 && (
          <div>
            <p className="t-label">{t("activity.detail.loras")}</p>
            <ul className="act-loras t-mono">
              {loras.map((l) => (
                <li key={l.loraId}>
                  {t("activity.detail.loraScale", { name: l.name, scale: l.scale })}
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </Section>
  );
}

function AssetThumb({
  id,
  label,
  caption,
  onOpen,
}: {
  id: string;
  label?: string;
  caption?: string;
  onOpen?: () => void;
}) {
  const src = thumbOf(id);
  const blurred = useBlurred(id);
  return (
    <figure className={cx("act-thumb", blurred && "is-blurred")}>
      <button type="button" aria-label={label} title={label} disabled={!onOpen} onClick={onOpen}>
        {src ? <img src={src} alt="" loading="lazy" draggable={false} /> : <span />}
      </button>
      {caption && <figcaption className="t-label">{caption}</figcaption>}
    </figure>
  );
}

function Json({ title, value }: { title: string; value: unknown }) {
  const { t } = useTranslation();
  if (value === undefined || value === null) return null;
  const text = prettyJson(value);
  return (
    <div className="act-json">
      <div className="act-json-head">
        <span className="t-label">{title}</span>
        <IconButton
          size="sm"
          label={t("activity.detail.copy")}
          icon={<Copy />}
          onClick={() => copy(text, t("activity.detail.copied"), t("activity.detail.copyFailed"))}
        />
      </div>
      <pre className="t-mono">{text}</pre>
    </div>
  );
}

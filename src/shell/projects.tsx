import { useMemo, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { Ban, ChevronDown, FolderPlus, ListChecks, RotateCw, TriangleAlert, X } from "lucide-react";
import {
  Button,
  Dialog,
  IconButton,
  Input,
  Menu,
  MenuCheckboxItem,
  MenuContent,
  MenuItem,
  MenuSeparator,
  MenuTrigger,
  Popover,
  cx,
} from "../components";
import { formatUsd } from "../catalog/price";
import type { Asset } from "../data/assets";
import { actions, useStudio } from "../data/store";
import { jobState, jobTitle, visibleJobs } from "./jobs";

/** Project switcher: router collections; new results are saved into the current one. */
export function ProjectMenu() {
  const { t } = useTranslation();
  const project = useStudio((s) => s.project);
  const projects = useStudio((s) => s.projects);
  const live = useStudio((s) => s.scenario) === "live";
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    void actions.createProject(name);
    setCreating(false);
    setName("");
  };

  return (
    <>
      <Menu>
        <MenuTrigger className="project">
          <span>{project ?? t("project.all")}</span>
          <ChevronDown aria-hidden />
        </MenuTrigger>
        <MenuContent>
          <MenuCheckboxItem checked={!project} onSelect={() => void actions.setProject(null)}>
            {t("project.all")}
          </MenuCheckboxItem>
          {projects.map((p) => (
            <MenuCheckboxItem
              key={p.name}
              checked={project?.toLowerCase() === p.name.toLowerCase()}
              onSelect={() => void actions.setProject(p.name)}
            >
              {p.name}
              <span className="menu-aux t-mono">{t("project.assets", { count: p.assets })}</span>
            </MenuCheckboxItem>
          ))}
          <MenuSeparator />
          <MenuItem icon={<FolderPlus />} disabled={!live} onSelect={() => setCreating(true)}>
            {t("project.new")}
          </MenuItem>
        </MenuContent>
      </Menu>
      <Dialog
        open={creating}
        onOpenChange={setCreating}
        title={t("project.newTitle")}
        description={t("project.newBody")}
      >
        <form className="project-form" onSubmit={submit}>
          <Input
            autoFocus
            aria-label={t("project.name")}
            placeholder={t("project.name")}
            value={name}
            maxLength={80}
            onChange={(e) => setName(e.target.value)}
          />
          <Button variant="primary" type="submit" disabled={!name.trim()}>
            {t("project.create")}
          </Button>
        </form>
      </Dialog>
    </>
  );
}

/** Running, failed and cancelled jobs with cancel, retry and clear (clearing never deletes assets). */
export function JobsMenu() {
  const { t } = useTranslation();
  const assets = useStudio((s) => s.assets);
  const dismissed = useStudio((s) => s.jobsDismissed);
  const jobs = useMemo(() => visibleJobs(assets, dismissed), [assets, dismissed]);
  const running = jobs.filter((a) => a.status === "running").length;
  const finished = jobs.filter((a) => a.status !== "running").map((a) => a.id);
  if (!jobs.length) return null;
  return (
    <Popover
      align="end"
      trigger={
        <button type="button" className="tb-stat tb-jobs" aria-label={t("jobs.title")}>
          <ListChecks aria-hidden />
          <span className="t-mono">{running || jobs.length}</span>
          {running > 0 && <span className="t-mono tb-word">{t("jobs.running")}</span>}
        </button>
      }
    >
      <div className="jobs-pop">
        <div className="jobs-head">
          <span className="t-label">{t("jobs.title")}</span>
          {finished.length > 0 && (
            <Button size="sm" variant="ghost" onClick={() => actions.dismissJobs(finished)}>
              {t("jobs.clear")}
            </Button>
          )}
        </div>
        <ul className="jobs-list stagger">
          {jobs.slice(0, 30).map((a) => (
            <JobRow key={a.id} a={a} />
          ))}
        </ul>
      </div>
    </Popover>
  );
}

function JobRow({ a }: { a: Asset }) {
  const { t } = useTranslation();
  const state = jobState(a);
  const status =
    state === "running"
      ? (a.progressText ?? t("jobs.queued"))
      : state === "cancelled"
        ? t("jobs.cancelled")
        : (a.error ?? t("timeline.failed"));
  const task = a.task === "import" || a.task === "extract" ? "" : t(`tasks.${a.task}`);
  const meta = [task, status, a.cost ? formatUsd(a.cost) : ""].filter(Boolean).join(" · ");
  return (
    <li className="jobs-row" data-state={state}>
      {state === "running" ? (
        <span className="jobs-spin" aria-hidden />
      ) : state === "cancelled" ? (
        <Ban aria-hidden className="fg-3" />
      ) : (
        <TriangleAlert aria-hidden className="fg-err" />
      )}
      <div className="jobs-text">
        <div className="t-meta t-strong" title={a.modelName}>
          {jobTitle(a)}
        </div>
        <div className={cx("t-mono", state === "failed" ? "fg-err" : "fg-3")} title={meta}>
          {meta}
        </div>
      </div>
      <div className="jobs-actions">
        {state === "running" ? (
          <Button size="sm" variant="ghost" onClick={() => actions.cancel(a.id)}>
            {t("jobs.cancel")}
          </Button>
        ) : (
          <>
            <Button
              size="sm"
              variant="ghost"
              icon={<RotateCw />}
              onClick={() => actions.retry(a.id)}
            >
              {t("jobs.retry")}
            </Button>
            <IconButton
              size="sm"
              label={t("jobs.remove")}
              icon={<X />}
              onClick={() => actions.dismissJobs([a.id])}
            />
          </>
        )}
      </div>
    </li>
  );
}

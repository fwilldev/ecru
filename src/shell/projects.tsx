import { useMemo, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { Ban, ChevronDown, FolderPlus, ListChecks, RotateCw, TriangleAlert } from "lucide-react";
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
} from "../components";
import { formatUsd } from "../catalog/price";
import { actions, useStudio } from "../data/store";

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

/** Running and failed jobs with cancel and retry. */
export function JobsMenu() {
  const { t } = useTranslation();
  const assets = useStudio((s) => s.assets);
  const jobs = useMemo(() => assets.filter((a) => a.status !== "done"), [assets]);
  const running = jobs.filter((a) => a.status === "running").length;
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
      <div className="jobs-pop stagger">
        <div className="t-label">{t("jobs.title")}</div>
        {jobs
          .slice()
          .reverse()
          .slice(0, 30)
          .map((a) => (
            <div key={a.id} className="jobs-row">
              {a.status === "failed" ? (
                <TriangleAlert aria-hidden className="fg-err" />
              ) : (
                <span className="jobs-spin" aria-hidden />
              )}
              <div className="jobs-text">
                <div className="t-meta">{a.modelName}</div>
                <div className="t-mono fg-3" title={a.error ?? a.progressText}>
                  {a.status === "failed"
                    ? (a.error ?? t("timeline.failed"))
                    : (a.progressText ?? t("jobs.queued"))}
                  {a.cost ? t("jobs.cost", { cost: formatUsd(a.cost) }) : ""}
                </div>
              </div>
              {a.status === "running" ? (
                <IconButton
                  size="sm"
                  label={t("jobs.cancel")}
                  icon={<Ban />}
                  onClick={() => actions.cancel(a.id)}
                />
              ) : (
                <IconButton
                  size="sm"
                  label={t("jobs.retry")}
                  icon={<RotateCw />}
                  onClick={() => actions.retry(a.id)}
                />
              )}
            </div>
          ))}
      </div>
    </Popover>
  );
}

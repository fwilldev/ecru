import { useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { ChevronDown, FolderPlus } from "lucide-react";
import {
  Button,
  Dialog,
  Input,
  Menu,
  MenuCheckboxItem,
  MenuContent,
  MenuItem,
  MenuSeparator,
  MenuTrigger,
} from "../components";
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

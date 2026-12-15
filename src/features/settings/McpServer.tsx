/** Settings › MCP server: on/off, port, token, limits, status and ready client configurations. */
import { useEffect, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { Copy, Eye, EyeOff, RefreshCw } from "lucide-react";
import { Badge, Button, Input, Section, Switch, Textarea, toast } from "../../components";
import {
  mcpClientConfig,
  mcpConfigure,
  mcpStatus,
  mcpToken,
  type McpClientKind,
  type McpConfig,
  type McpStatus,
} from "../../core";
import { inTauri } from "../../shell/window-controls";

const CLIENTS: McpClientKind[] = ["claude-desktop", "claude-code", "cursor"];
const POLL_MS = 3000;

const time = new Intl.DateTimeFormat(undefined, { timeStyle: "short" });

export function McpServerSection() {
  const { t } = useTranslation();
  const [status, setStatus] = useState<McpStatus | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [renewed, setRenewed] = useState(0);
  const fail = (e: unknown) =>
    toast({ tone: "err", title: t("mcp.saveFailed"), description: String(e) });

  useEffect(() => {
    if (!inTauri) return;
    let live = true;
    const load = () =>
      mcpStatus().then(
        (s) => live && setStatus(s),
        () => undefined,
      );
    void load();
    const timer = setInterval(() => void load(), POLL_MS);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, []);

  const configure = (patch: Partial<McpConfig>) => mcpConfigure(patch).then(setStatus, fail);
  const copy = (text: string, title: string) =>
    navigator.clipboard.writeText(text).then(() => toast({ tone: "ok", title }), fail);
  const copyConfig = (client: McpClientKind) =>
    mcpClientConfig(client).then((c) => copy(c, t("mcp.configCopied")), fail);
  const renew = () =>
    mcpToken(true).then((v) => {
      setToken((shown) => (shown ? v : null));
      setRenewed((n) => n + 1);
      toast({ tone: "ok", title: t("mcp.tokenRenewed"), description: t("mcp.tokenRenewedBody") });
    }, fail);

  const cfg = status?.config;
  const state = !cfg?.enabled ? "off" : status?.error ? "error" : status?.running ? "on" : "off";
  return (
    <Section label={t("mcp.title")}>
      <div className="settings-row" data-setting-id="integrations.mcp">
        <div>
          <p className="t-strong">{t("mcp.enable")}</p>
          <p className="fg-2">{t("mcp.enableBody")}</p>
          {status?.error && <p className="fg-err">{status.error}</p>}
        </div>
        <div className="mcp-state">
          <Badge tone={state === "on" ? "ok" : state === "error" ? "err" : undefined}>
            {t(`mcp.state.${state}`, { port: cfg?.port ?? 0 })}
          </Badge>
          <Switch
            checked={!!cfg?.enabled}
            disabled={!inTauri || !status}
            onCheckedChange={(enabled) => void configure({ enabled })}
            label={<span className="visually-hidden">{t("mcp.enable")}</span>}
          />
        </div>
      </div>
      {cfg && (
        <>
          <NumberRow
            key={`port:${cfg.port}`}
            title={t("mcp.port")}
            body={t("mcp.portBody")}
            value={cfg.port}
            valid={(n) => Number.isInteger(n) && n >= 1024 && n <= 65535}
            onSave={(port) => configure({ port })}
          />
          <div className="settings-row">
            <div>
              <p className="t-strong">{t("mcp.confirm")}</p>
              <p className="fg-2">{t("mcp.confirmSettingBody")}</p>
            </div>
            <Switch
              checked={cfg.confirm}
              onCheckedChange={(confirm) => void configure({ confirm })}
              label={<span className="visually-hidden">{t("mcp.confirm")}</span>}
            />
          </div>
          <div className="settings-row">
            <div>
              <p className="t-strong">{t("mcp.token")}</p>
              <p className="fg-2">{t("mcp.tokenBody")}</p>
              <p className="t-mono fg-3 mcp-token">{token ?? t("mcp.tokenHidden")}</p>
            </div>
            <div className="budget-edit">
              <Button
                size="sm"
                variant="ghost"
                icon={token ? <EyeOff /> : <Eye />}
                onClick={() => (token ? setToken(null) : void mcpToken(false).then(setToken, fail))}
              >
                {t(token ? "mcp.hide" : "mcp.show")}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                icon={<Copy />}
                onClick={() =>
                  void mcpToken(false).then((v) => copy(v, t("mcp.tokenCopied")), fail)
                }
              >
                {t("mcp.copy")}
              </Button>
              <Button size="sm" variant="ghost" icon={<RefreshCw />} onClick={() => void renew()}>
                {t("mcp.renew")}
              </Button>
            </div>
          </div>
          <div className="settings-row">
            <div>
              <p className="t-strong">{t("mcp.setup")}</p>
              <p className="fg-2">{t("mcp.setupBody")}</p>
            </div>
            <div className="budget-edit">
              {CLIENTS.map((c) => (
                <Button key={c} size="sm" icon={<Copy />} onClick={() => void copyConfig(c)}>
                  {t(`mcp.client.${c}`)}
                </Button>
              ))}
            </div>
          </div>
          {cfg.enabled && (
            <AgentSetup
              key={`${cfg.port}:${renewed}`}
              shown={!!token}
              onCopy={(text) => void copy(text, t("mcp.setupCopied"))}
            />
          )}
          <div className="settings-row">
            <div>
              <p className="t-strong">{t("mcp.activity")}</p>
              {status.clients.length ? (
                <p className="fg-2">
                  {t("mcp.clients", {
                    list: status.clients.map((c) => `${c.name} ${c.version}`.trim()).join(", "),
                  })}
                </p>
              ) : (
                <p className="fg-3">{t("mcp.noClients")}</p>
              )}
              {status.calls.slice(0, 5).map((c) => (
                <p key={`${c.at}:${c.tool}:${c.ms}`} className="t-mono fg-3">
                  {t(c.ok ? "mcp.call" : "mcp.callFailed", {
                    time: time.format(c.at * 1000),
                    client: c.client,
                    tool: c.tool,
                    ms: c.ms,
                  })}
                </p>
              ))}
            </div>
          </div>
        </>
      )}
    </Section>
  );
}

/**
 * "Set up in any agent": instructions with the token, like the client configurations. The token is
 * masked on screen unless shown above; Copy always copies the full text.
 */
function AgentSetup({ shown, onCopy }: { shown: boolean; onCopy: (text: string) => void }) {
  const { t } = useTranslation();
  const [setup, setSetup] = useState<{ text: string; token: string } | null>(null);
  useEffect(() => {
    let live = true;
    Promise.all([mcpClientConfig("any"), mcpToken(false)]).then(
      ([text, token]) => live && setSetup({ text, token }),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, []);
  const view = setup
    ? shown
      ? setup.text
      : setup.text.split(setup.token).join(t("mcp.tokenMasked"))
    : "";
  return (
    <div className="settings-row mcp-agent" data-setting-id="integrations.mcpAgent">
      <div>
        <p className="t-strong">{t("mcp.agentTitle")}</p>
        <p className="fg-2">{t("mcp.agentBody")}</p>
        <Textarea
          className="mcp-agent-text t-mono"
          readOnly
          rows={12}
          aria-label={t("mcp.agentTitle")}
          value={view}
        />
      </div>
      <Button
        size="sm"
        icon={<Copy />}
        disabled={!setup}
        onClick={() => setup && onCopy(setup.text)}
      >
        {t("mcp.copy")}
      </Button>
    </div>
  );
}

function NumberRow({
  title,
  body,
  value,
  valid,
  onSave,
}: {
  title: string;
  body: string;
  value: number;
  valid: (n: number) => boolean;
  onSave: (n: number) => Promise<unknown>;
}) {
  const { t } = useTranslation();
  const [text, setText] = useState(String(value));
  const [busy, setBusy] = useState(false);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const n = Number(text.replace(",", "."));
    if (!text.trim() || !Number.isFinite(n) || !valid(n)) {
      toast({ tone: "warn", title: t("mcp.invalid") });
      return;
    }
    setBusy(true);
    void onSave(n).finally(() => setBusy(false));
  };
  return (
    <form className="settings-row" onSubmit={submit}>
      <div>
        <p className="t-strong">{title}</p>
        <p className="fg-2">{body}</p>
      </div>
      <div className="budget-edit">
        <Input
          mono
          inputMode="decimal"
          aria-label={title}
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
        <Button size="sm" type="submit" loading={busy}>
          {t("mcp.save")}
        </Button>
      </div>
    </form>
  );
}

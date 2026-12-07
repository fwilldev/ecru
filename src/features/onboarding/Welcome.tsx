import type { CSSProperties, ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Dialog as D } from "radix-ui";
import { MonolithMark } from "../../shell/mark";

/** Brand line icons: 24 grid, thin strokes, mitred (square) corners; `pathLength` lets them draw in. */
function LineIcon({ children }: { children: ReactNode }) {
  return (
    <svg
      className="onb-icon"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.25}
      strokeLinejoin="miter"
      strokeLinecap="butt"
      aria-hidden
      focusable="false"
    >
      {children}
    </svg>
  );
}

const ICONS = {
  // A square-bowed key.
  byok: (
    <LineIcon>
      <rect x="2.5" y="8.5" width="7" height="7" pathLength={1} />
      <path d="M9.5 12h12v3.5M17.5 12v2.5" pathLength={1} />
    </LineIcon>
  ),
  // A screen holding a block of data, on its stand.
  local: (
    <LineIcon>
      <rect x="2.5" y="4.5" width="19" height="12" pathLength={1} />
      <rect x="9.5" y="8" width="5" height="5" pathLength={1} />
      <path d="M12 16.5v3.5M8 20.5h8" pathLength={1} />
    </LineIcon>
  ),
  // A mast whose signal is struck through.
  telemetry: (
    <LineIcon>
      <path d="M12 12v9M9 21h6" pathLength={1} />
      <path d="M8 8.5h8M5.5 5h13" pathLength={1} />
      <path d="M3.5 3.5l17 17" pathLength={1} />
    </LineIcon>
  ),
};

export function Welcome() {
  const { t } = useTranslation();
  return (
    <div className="onb-welcome">
      <div className="onb-brand" role="img" aria-label={t("app.name")}>
        <MonolithMark className="onb-brand-mark" />
        <span className="onb-brand-word" aria-hidden>
          {t("app.wordmark")}
        </span>
      </div>
      <D.Title className="t-big onb-title onb-claim">{t("onboarding.welcome.title")}</D.Title>
      <p className="onb-lead fg-2 onb-claim-lead">{t("onboarding.welcome.lead")}</p>
      <ul className="onb-facts onb-welcome-facts">
        {(["byok", "local", "telemetry"] as const).map((k, i) => (
          <li key={k} style={{ "--i": i } as CSSProperties}>
            {ICONS[k]}
            <p className="t-strong">{t(`onboarding.welcome.${k}Title`)}</p>
            <p className="fg-2">{t(`onboarding.welcome.${k}Body`)}</p>
          </li>
        ))}
      </ul>
    </div>
  );
}

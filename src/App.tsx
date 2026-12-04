import { useTranslation } from "react-i18next";

export default function App() {
  const { t } = useTranslation();
  return (
    <main className="shell">
      <header>
        <h1>{t("app.name")}</h1>
        <p>{t("app.tagline")}</p>
      </header>
      <section>
        <h2>{t("placeholder.title")}</h2>
        <p>{t("placeholder.body")}</p>
      </section>
    </main>
  );
}

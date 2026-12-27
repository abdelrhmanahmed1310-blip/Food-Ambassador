import { Monitor, Moon, Sun } from "lucide-react";
import { getTranslations } from "next-intl/server";
import { setThemeAction } from "@/server/actions/theme";
import { currentTheme, THEMES } from "@/server/theme";

const ICON = { light: Sun, dark: Moon, system: Monitor } as const;

/** Light, dark or the device's theme: one button each, the current one pressed (ADR-316). */
export async function ThemeSwitcher() {
  const [theme, t] = await Promise.all([currentTheme(), getTranslations("theme")]);
  return (
    <form
      action={setThemeAction}
      className="inline-flex rounded-md"
      role="group"
      aria-label={t("label")}
    >
      {THEMES.map((v) => {
        const Icon = ICON[v];
        return (
          <button
            key={v}
            type="submit"
            name="theme"
            value={v}
            aria-pressed={theme === v}
            title={t(v)}
            className={`rounded-md p-1.5 ${theme === v ? "bg-surface-muted text-foreground" : "text-muted hover:text-foreground"}`}
          >
            <Icon aria-hidden="true" className="size-4" />
            <span className="sr-only">{t(v)}</span>
          </button>
        );
      })}
    </form>
  );
}

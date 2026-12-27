import "server-only";
import { cookies } from "next/headers";

/**
 * The person's colour theme (DECISIONS.md ADR-316): light, dark, or the
 * device's setting (the default). Kept in a cookie on the device.
 */
export const THEMES = ["light", "dark", "system"] as const;
export type Theme = (typeof THEMES)[number];
export const THEME_COOKIE = "fa_theme";

export const isTheme = (v: unknown): v is Theme => THEMES.includes(v as Theme);

export async function currentTheme(): Promise<Theme> {
  const v = (await cookies()).get(THEME_COOKIE)?.value;
  return isTheme(v) ? v : "system";
}

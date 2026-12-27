"use server";

import { cookies } from "next/headers";
import { revalidatePath } from "next/cache";
import { isTheme, THEME_COOKIE } from "@/server/theme";

const ONE_YEAR = 60 * 60 * 24 * 365;

/** Keep the chosen colour theme in a cookie (ADR-316). */
export async function setThemeAction(formData: FormData): Promise<void> {
  const theme = formData.get("theme");
  if (!isTheme(theme)) return;
  (await cookies()).set(THEME_COOKIE, theme, {
    path: "/",
    maxAge: ONE_YEAR,
    sameSite: "lax",
    httpOnly: true,
  });
  revalidatePath("/", "layout");
}

/**
 * What changed in how the agents are set up (DECISIONS.md ADR-264), read
 * from the audit log. Pure helpers; the service reads the events.
 */

/** Audit actions that change how agents behave, not what they did. */
export const CHANGELOG_ACTIONS = [
  "agent.updated",
  "agent.trust_raised",
  "agent.trust_lowered",
  "agent.actions_paused",
  "agent.actions_resumed",
  "agent.pause_lifted",
  "agent.line_pause_lifted",
  "agent.reminders_paused",
  "agent.reminders_resumed",
  "agent.note_templates_set",
  "agent.notify_hours_set",
  "agent.retention_set",
  "agent.value_targets_set",
  "agent.week_start_set",
  "agent.history_purged",
] as const;

/** The fields whose values differ, compared as JSON (arrays and objects too). */
export function changedFields(
  before: Record<string, unknown>,
  after: Record<string, unknown>,
): Record<string, { from: unknown; to: unknown }> {
  const out: Record<string, { from: unknown; to: unknown }> = {};
  for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
    const from = before[key] ?? null;
    const to = after[key] ?? null;
    if (JSON.stringify(from) !== JSON.stringify(to)) out[key] = { from, to };
  }
  return out;
}

const PERSON_KEY = /(userid|userids|^runas)$/i;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * An event's changes with people named instead of their IDs: a value under a
 * key naming a user (…UserId, runAs), also inside { from, to }, becomes the
 * person's name, or "a former member" when they are not known.
 */
export function namePeople(changes: unknown, names: ReadonlyMap<string, string>): unknown {
  const name = (v: unknown): unknown =>
    typeof v === "string"
      ? UUID.test(v)
        ? (names.get(v) ?? "a former member")
        : v || null
      : Array.isArray(v)
        ? v.map(name)
        : v;
  const walk = (v: unknown, personal: boolean): unknown => {
    if (personal) {
      if (v && typeof v === "object" && !Array.isArray(v) && ("from" in v || "to" in v)) {
        const o = v as { from?: unknown; to?: unknown };
        return { from: name(o.from ?? null), to: name(o.to ?? null) };
      }
      return v === null ? null : name(v);
    }
    if (Array.isArray(v)) return v.map((x) => walk(x, false));
    if (v && typeof v === "object")
      return Object.fromEntries(
        Object.entries(v).map(([k, x]) => [k, walk(x, PERSON_KEY.test(k))]),
      );
    return v;
  };
  return walk(changes, false);
}

/** Every user ID an event's changes mention, to look their names up. */
export function peopleIn(changes: unknown): string[] {
  const out = new Set<string>();
  const add = (v: unknown) => {
    if (typeof v === "string" && UUID.test(v)) out.add(v);
    else if (Array.isArray(v)) v.forEach(add);
    else if (v && typeof v === "object") {
      const o = v as { from?: unknown; to?: unknown };
      add(o.from);
      add(o.to);
    }
  };
  const walk = (v: unknown) => {
    if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === "object")
      for (const [k, x] of Object.entries(v)) {
        if (PERSON_KEY.test(k)) add(x);
        else walk(x);
      }
  };
  walk(changes);
  return [...out];
}

export interface ChangeLine {
  field: string;
  from?: unknown;
  to?: unknown;
  value?: unknown;
}

/**
 * An entry's changes as lines for the Changes page (ADR-265): each changed
 * field with from and to; other recorded facts as a value. Saved settings
 * show only what changed.
 */
export function changeLines(changes: unknown): ChangeLine[] {
  const c = (changes && typeof changes === "object" ? changes : {}) as Record<string, unknown>;
  const fromTo = (v: unknown): v is { from: unknown; to: unknown } =>
    !!v && typeof v === "object" && !Array.isArray(v) && "from" in v && "to" in v;
  const lines: ChangeLine[] = [];
  if (c.changed && typeof c.changed === "object")
    for (const [field, v] of Object.entries(c.changed as Record<string, unknown>))
      if (fromTo(v)) lines.push({ field, from: v.from, to: v.to });
  const savedSettings = "changed" in c;
  for (const [field, v] of Object.entries(c)) {
    if (field === "changed") continue;
    // A save's full field list is noise once the changes are listed; who it runs as stays.
    if (savedSettings && field !== "runAs") continue;
    if (fromTo(v)) lines.push({ field, from: v.from, to: v.to });
    else lines.push({ field, value: v });
  }
  return lines;
}

/** A value as short text: empty as "—", lists joined, objects as compact JSON. */
export function showValue(v: unknown, words: { yes: string; no: string }, max = 120): string {
  const one = (x: unknown): string =>
    x === null || x === undefined || x === ""
      ? "—"
      : typeof x === "boolean"
        ? x
          ? words.yes
          : words.no
        : typeof x === "object"
          ? JSON.stringify(x)
          : String(x);
  const text = Array.isArray(v) ? (v.length ? v.map(one).join(", ") : "—") : one(v);
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/** The agent fields a save sets besides its own settings (ADR-264). */
export const TOP_LEVEL_FIELDS = ["enabled", "autonomy", "runHour", "runDays", "extraRunHours"];

/**
 * Undoing a save (ADR-266): each field it changed goes back to its earlier
 * value, but only while every one of them still holds what the save set. A
 * field changed again since stops the whole undo, so a later decision is
 * never overwritten unseen.
 */
export function undoPlan(
  changed: Record<string, { from: unknown; to: unknown }>,
  current: Record<string, unknown>,
): { ok: true; restore: Record<string, unknown> } | { ok: false; changedSince: string[] } {
  const keys = Object.keys(changed);
  const changedSince = keys.filter(
    (k) => JSON.stringify(current[k] ?? null) !== JSON.stringify(changed[k]!.to ?? null),
  );
  if (changedSince.length) return { ok: false, changedSince };
  return { ok: true, restore: Object.fromEntries(keys.map((k) => [k, changed[k]!.from])) };
}

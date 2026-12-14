import { LEVELS, ageOn } from "./leaderboard";
import { todayISO } from "./velo";

/* ------------------------------------------------------------------ *
 * The athlete profile, as data.
 *
 * One array drives the form, the API's write-allowlist and validation,
 * the role filter, and the roster's completeness count. They cannot
 * disagree about which fields exist or who may see them, because there
 * is only one list to disagree with.
 * ------------------------------------------------------------------ */

export type FieldKind = "text" | "number" | "date" | "select" | "textarea";

export interface ProfileField {
  key: string;
  label: string;
  kind: FieldKind;
  section: "identity" | "physical" | "school" | "contact" | "health";
  /** false = coach only, for reading as well as writing */
  athleteCanSee: boolean;
  athleteCanEdit: boolean;
  /**
   * The athlete may set this while it is blank, but not change it afterwards.
   * Lets him supply a fact about himself once without being able to revise it
   * later — birth date drives the leaderboard's age bands, so a quiet edit
   * would move him between boards the whole facility reads.
   */
  athleteSetOnce?: boolean;
  /** counts toward the roster's "N missing" marker */
  required?: boolean;
  /** counts only when the athlete is under 18 */
  requiredIfMinor?: boolean;
  options?: readonly string[];
  min?: number;
  max?: number;
  /** decimal places the backing column allows; absent/0 = integer column */
  decimals?: number;
  maxLength?: number;
  unit?: string;
  help?: string;
}

export const PROFILE_SECTIONS: { id: ProfileField["section"]; title: string }[] = [
  { id: "identity", title: "Who you are" },
  { id: "physical", title: "Physical" },
  { id: "school", title: "School" },
  { id: "contact", title: "Contact" },
  { id: "health", title: "Health" },
];

export const STATUSES = ["On-Site", "Remote"] as const;

/**
 * Training block. Cole's three, in the order an athlete moves through them.
 *
 * Changing this is one of the things that earns a re-screen regardless of the
 * clock: a new block is a new set of demands, and a limitation that didn't
 * matter in the off-season can matter the week live BP starts.
 */
export const PHASES = ["Off-season", "Build", "In-season"] as const;
export const BATS = ["R", "L", "S"] as const;

export const PROFILE_FIELDS: ProfileField[] = [
  // identity
  { key: "firstName", label: "First name", kind: "text", section: "identity",
    athleteCanSee: true, athleteCanEdit: true, required: true, maxLength: 80 },
  { key: "lastName", label: "Last name", kind: "text", section: "identity",
    athleteCanSee: true, athleteCanEdit: true, required: true, maxLength: 80 },
  // Read-only for the athlete, like `level`: the youth age bands derive from
  // it and those boards are visible to everyone in the building, so it is a
  // The athlete fills it in once — at signup or from his profile while it is
  // still blank — and it is the coach's to correct after that. Age bands derive
  // from it, and those boards are visible facility-wide.
  { key: "birthDate", label: "Date of birth", kind: "date", section: "identity",
    athleteCanSee: true, athleteCanEdit: false, athleteSetOnce: true,
    required: true },
  // His login. Editable by the coach only: a typo here locks him out.
  { key: "inviteEmail", label: "Login email", kind: "text", section: "identity",
    athleteCanSee: true, athleteCanEdit: false, maxLength: 200 },
  /*
   * Both are the athlete's to set. They were coach-only, which bought a little
   * leaderboard integrity and cost the coach a round of chasing per athlete —
   * a bad trade at this facility's size, where a mis-declared level is obvious
   * on the boards within a day.
   *
   * Level still stamps a session at the moment it is logged and is never
   * re-stamped, so correcting it fixes future sessions and leaves the already
   * stamped ones where they were. That is the price of letting him choose, and
   * it is why the coach can always overrule him.
   */
  { key: "level", label: "Level", kind: "select", section: "identity",
    athleteCanSee: true, athleteCanEdit: true, required: true, options: LEVELS },
  { key: "status", label: "Training", kind: "select", section: "identity",
    athleteCanSee: true, athleteCanEdit: true, options: STATUSES },
  { key: "phase", label: "Phase", kind: "select", section: "identity",
    athleteCanSee: true, athleteCanEdit: false, options: PHASES },

  // physical
  { key: "heightIn", label: "Height", kind: "number", section: "physical",
    athleteCanSee: true, athleteCanEdit: true, required: true,
    min: 30, max: 90, unit: "in", help: "Inches. 6'0\" is 72" },
  { key: "weightLb", label: "Weight", kind: "number", section: "physical",
    athleteCanSee: true, athleteCanEdit: true, required: true,
    min: 50, max: 500, decimals: 1, unit: "lb" },
  { key: "hand", label: "Throws", kind: "select", section: "physical",
    athleteCanSee: true, athleteCanEdit: true, options: ["R", "L"] },
  { key: "bats", label: "Bats", kind: "select", section: "physical",
    athleteCanSee: true, athleteCanEdit: true, options: BATS },

  // school
  { key: "school", label: "School", kind: "text", section: "school",
    athleteCanSee: true, athleteCanEdit: true, required: true, maxLength: 120 },
  { key: "hsGradYear", label: "HS grad year", kind: "number", section: "school",
    athleteCanSee: true, athleteCanEdit: true, min: 1900, max: 2100 },
  { key: "collegeGradYear", label: "College grad year", kind: "number", section: "school",
    athleteCanSee: true, athleteCanEdit: true, min: 1900, max: 2100 },

  // contact
  { key: "phone", label: "Phone", kind: "text", section: "contact",
    athleteCanSee: true, athleteCanEdit: true, required: true, maxLength: 40 },
  { key: "guardianName", label: "Parent / guardian", kind: "text", section: "contact",
    athleteCanSee: true, athleteCanEdit: true, requiredIfMinor: true, maxLength: 120 },
  { key: "guardianPhone", label: "Parent / guardian phone", kind: "text", section: "contact",
    athleteCanSee: true, athleteCanEdit: true, requiredIfMinor: true, maxLength: 40 },
  { key: "emergencyContact", label: "Emergency contact", kind: "text", section: "contact",
    athleteCanSee: true, athleteCanEdit: true, maxLength: 200 },

  // health
  { key: "injuryNotes", label: "Injury history", kind: "textarea", section: "health",
    athleteCanSee: true, athleteCanEdit: true, maxLength: 2000,
    help: "Anything that has kept you off the mound, and anything limiting you now" },
  // The coach's own notes. Never leaves the server for an athlete.
  { key: "coachNotes", label: "Coach notes", kind: "textarea", section: "health",
    athleteCanSee: false, athleteCanEdit: false, maxLength: 2000,
    help: "Only you can see this" },
];

/**
 * Split on the LAST space. "Mary Jo Smith" is far more likely to be
 * Mary Jo / Smith than Mary / Jo Smith; a compound surname like
 * "Juan de la Cruz" comes out wrong and gets fixed on the roster.
 */
export function splitName(full: string): { first: string; last: string } {
  const parts = full.trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return { first: "", last: "" };
  if (parts.length === 1) return { first: parts[0], last: "" };
  return { first: parts.slice(0, -1).join(" "), last: parts[parts.length - 1] };
}

/** The ONLY way `name` is ever built. */
export function joinName(first: string, last: string): string {
  return [first.trim(), last.trim()].filter(Boolean).join(" ");
}

/** Coach-only athlete values that are not profile fields. */
const COACH_ONLY_COLUMNS = ["celebrateWeightGain"];

/**
 * Drop fields this viewer may not see. Deletes the key rather than
 * blanking it — a null `coachNotes` in a payload still tells an athlete
 * the field exists.
 */
export function visibleProfile<T extends Record<string, unknown>>(
  athlete: T,
  isCoach: boolean,
): Partial<T> {
  if (isCoach) return { ...athlete };
  const hidden = new Set<string>([
    ...PROFILE_FIELDS.filter((f) => !f.athleteCanSee).map((f) => f.key),
    ...COACH_ONLY_COLUMNS,
  ]);
  const out: Partial<T> = {};
  for (const [k, v] of Object.entries(athlete))
    if (!hidden.has(k)) (out as Record<string, unknown>)[k] = v;
  return out;
}

/** True when a stored value counts as "not filled in yet". */
export function isBlankValue(v: unknown): boolean {
  return v == null || (typeof v === "string" && v.trim() === "");
}

/**
 * Keys this role may write. The API's allowlist, not a UI hint.
 *
 * `current` is the athlete's stored row, needed because one rule is
 * value-dependent: a set-once field is writable by the athlete only while it
 * is blank. A coach's answer never depends on it. Omit it and set-once fields
 * are treated as locked, which is the safe direction to fail.
 */
export function editableKeys(
  isCoach: boolean,
  current?: Record<string, unknown> | null,
): string[] {
  return PROFILE_FIELDS.filter(
    (f) =>
      isCoach ||
      f.athleteCanEdit ||
      (f.athleteSetOnce && !!current && isBlankValue(current[f.key])),
  ).map((f) => f.key);
}

const isBlank = (v: unknown) =>
  v == null || (typeof v === "string" && v.trim() === "");

/**
 * Which required fields are still blank. Only the ones a coach actually
 * chases count — marking every row for a missing grad year would be
 * the same as marking none of them.
 */
export function missingProfileFields(a: {
  [k: string]: unknown;
  birthDate?: string | null;
}): string[] {
  const birthDate = a.birthDate as string | null | undefined;
  // Local date, not UTC: `todayISO()` is the house helper every other date in
  // this app uses. A UTC "today" flips the minor/adult cutoff up to seven
  // hours early on a birthday, dropping the guardian requirement with it.
  const today = todayISO();
  const age = birthDate ? ageOn(birthDate, today) : null;
  const isMinor = age != null && age >= 0 && age < 18;
  return PROFILE_FIELDS.filter(
    (f) => (f.required || (f.requiredIfMinor && isMinor)) && isBlank(a[f.key]),
  ).map((f) => f.key);
}

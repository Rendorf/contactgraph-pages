/** "Last verified" for the Settings sync card (B-004). Pure: no Firebase, no React, so a Node test can cover it. */
export type SyncVerificationSource = {
  status?: string;
  finished_at?: string;
  result?: { hermes_included?: boolean };
  /** Written by the Mac runner after a succeeded run and kept across later runs (D-043). */
  last_verified_at?: string;
  /** Comma-separated copy names, e.g. "Mac, Firebase, Hermes" (the control document has no arrays). */
  last_verified_copies?: string;
  /** Set only when a succeeded run included Hermes. */
  last_hermes_verified_at?: string;
};
export type SyncVerification = { verifiedAt: string | null; copies: string[]; label: string; warning: string };

export const VERIFIED_MAX_AGE_HOURS = 48;
const HOUR = 3_600_000;
const validTime = (value: unknown): value is string => typeof value === "string" && value.length <= 35 && Number.isFinite(Date.parse(value));
const bakuFormat = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Baku", day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: false });
export const formatBaku = (iso: string) => `${bakuFormat.format(new Date(iso))} (Baku)`;
export function ageText(from: string, now: Date) {
  const hours = Math.max(0, (now.getTime() - Date.parse(from)) / HOUR);
  return hours < 48 ? `${Math.floor(hours)} hours` : `${Math.floor(hours / 24)} days`;
}

export function syncVerification(control: SyncVerificationSource | null | undefined, now = new Date()): SyncVerification {
  const fallback = control?.status === "succeeded" && validTime(control.finished_at);
  const verifiedAt = validTime(control?.last_verified_at) ? control!.last_verified_at! : fallback ? control!.finished_at! : null;
  if (!verifiedAt) return { verifiedAt: null, copies: [], label: "Never verified", warning: "No sync run has verified the copies yet." };
  const copies = typeof control?.last_verified_copies === "string" && control.last_verified_copies.trim()
    ? control.last_verified_copies.split(",").map((name) => name.trim()).filter(Boolean).slice(0, 5)
    : ["Mac", "Firebase", ...(control?.result?.hermes_included ? ["Hermes"] : [])];
  const warnings: string[] = [];
  if (now.getTime() - Date.parse(verifiedAt) > VERIFIED_MAX_AGE_HOURS * HOUR) warnings.push(`Not verified for ${ageText(verifiedAt, now)}`);
  const hermesAt = validTime(control?.last_hermes_verified_at) ? control!.last_hermes_verified_at! : copies.includes("Hermes") ? verifiedAt : null;
  if (!hermesAt) warnings.push("Hermes never verified");
  else if (now.getTime() - Date.parse(hermesAt) > VERIFIED_MAX_AGE_HOURS * HOUR) warnings.push(`Hermes not verified for ${ageText(hermesAt, now)}`);
  return { verifiedAt, copies, label: formatBaku(verifiedAt), warning: warnings.join(" · ") };
}

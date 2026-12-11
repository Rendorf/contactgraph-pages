/** Shared by the contact editor and its tests (B-052). */
type WithPhoto = { photo_url?: string };

/** Canonical JSON of a contact without the transient photo URL: the "All fields" view and the unsaved-edits check use it. */
export const contactJson = <T extends WithPhoto>(contact: T) => {
  const { photo_url: _photoUrl, ...fields } = contact;
  return JSON.stringify(fields, null, 2);
};

/** True when the editor holds changes that closing would lose. A missing side means nothing to lose. */
export const hasUnsavedEdits = <T extends WithPhoto>(saved: T | null | undefined, draft: T | null | undefined) =>
  Boolean(saved && draft) && contactJson(saved as T) !== contactJson(draft as T);

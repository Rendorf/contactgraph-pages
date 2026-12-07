# Threat note: private health log

Date: 2026-12-07
Backlog: B-104

## Sensitive assets and boundaries

- Daily wellbeing scores, symptoms, temperatures, medicine doses, sleep figures, habits and notes for the owner and for family members are special-category health data.
- The health log lives in its own stores: `health_profiles` and `health_months` in Firestore and DuckDB. It is never attached to a contact record, never shown on a contact page, and never included in contact exports (vCard, Markdown, CSV) or AI features.
- DuckDB HTTP authorization and Firestore rules are the enforcement boundaries. Hiding the module in React is only a usability measure.

## Controls implemented

- Reading needs `health.view`; any write needs `health.view` and `health.manage`. Neither permission is implied by contact, follow-up or meeting permissions. The owner role holds them implicitly; a non-owner role gets them only when the owner grants them in **Users & roles**.
- Server input uses action-specific allowlists (`save-day`, `create-profile`, `update-profile`, `delete-profile`), strict IDs, real calendar dates from 1990 to tomorrow, bounded lists and text, and a numeric range for every measurement. DuckDB queries are parameterized and run inside a transaction.
- A day edit carries the value it replaces. The store refuses the write when that day changed on another device, so two devices cannot silently overwrite each other.
- One document per person per month with one field per day keeps Firestore reads low and lets the three-way sync merge edits to different days of the same month field by field.
- Firestore rules check each month document's structure: allowed keys only (`d01`–`d31` plus system fields), a valid month, a matching ID, a day field that exists in that month, an existing profile, an unchanged owner of the month, the revision sequence and the signed-in writer. Profiles are fully validated by rule. Your own profile cannot be deleted.
- Day contents are validated by the shared health model before every write, skipped by the reader when invalid, and validated again by `scripts/health_log.py` before anything reaches DuckDB. Firestore counts every nested value against its 1,000-expression budget, so per-day content checks in rules fail once a month holds about ten days (measured in the emulator on 2026-12-07).
- Profile deletion (family members only) runs online only and removes that person's months first.
- Tests use synthetic people and entries. Real entries, family names and habit vocabulary stay in the private stores; the defaults in `app/health-model.ts` are generic.

## Residual risks

- A client holding `health.manage` could write a structurally valid month whose day contents are malformed. The app ignores such days, and the next three-way sync refuses the record with a validation error instead of copying it to DuckDB. Only roles the owner trusts with health data hold this permission.
- Offline edits on a trusted device queue the whole month. If another device changed the same month meanwhile, the outbox reports a conflict for review rather than merging days automatically.
- Deleting a family member's log in Firestore uses batched deletes, not one transaction. A connection failure can leave some months behind; they stay private and are removed by retrying.

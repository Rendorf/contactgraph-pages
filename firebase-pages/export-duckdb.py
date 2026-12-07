"""Export a closed ContactGraph DuckDB backup for private Firebase migration.

Run from contactgraph-app with the root venv. The output stays outside this
public source repository and is never used by the Pages build.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import sys
from pathlib import Path

import duckdb

APP_ROOT = Path(__file__).resolve().parents[1]
ROOT = APP_ROOT.parent
sys.path.insert(0, str(ROOT / "scripts"))
from contactdb import list_canvases, list_contacts, list_holiday_messages, list_holidays, list_meeting_recordings, list_meetings  # noqa: E402
import contactdb  # noqa: E402
from calendar_states import list_states  # noqa: E402
import contact_links  # noqa: E402
import meeting_lists  # noqa: E402
import health_log  # noqa: E402

if not hasattr(contactdb, "validate_canvas_kanban"):
    raise RuntimeError("Update the ContactGraph server code before exporting or synchronizing Kanban boards.")


OSINT_TABLES = ("settings", "monitors", "feeds", "items", "runs", "candidates", "provider_findings")


def export(database: Path, output: Path, osint_database: Path | None = None) -> dict[str, int]:
    database = database.resolve(strict=True)
    output = output.resolve()
    if output == database or output.is_relative_to(APP_ROOT) or output.suffix != ".json":
        raise ValueError("Choose a private JSON output path outside the public app repository.")
    connection = duckdb.connect(str(database), read_only=True)
    try:
        actions = [dict(zip(("id", "contact_id", "title", "due_date", "status", "completed_on"), row))
                   for row in connection.execute("SELECT id, contact_id, title, due_date::VARCHAR, status, completed_on::VARCHAR FROM followup_actions").fetchall()]
        settings = [dict(zip(("id", "cadence_days", "snoozed_until", "dismissed_activity_on"), row))
                    for row in connection.execute("SELECT contact_id, cadence_days, snoozed_until::VARCHAR, dismissed_activity_on::VARCHAR FROM followup_settings").fetchall()]
        roles = [{"id": id_, "name": name, "permissions": json.loads(permissions)}
                 for id_, name, permissions in connection.execute("SELECT id, name, permissions FROM auth_roles").fetchall()]
        members = [{"id": id_, "username": username, "display_name": display_name, "role_id": role_id,
                    "active": active, "email": email.lower() if email else None}
                   for id_, username, display_name, role_id, active, email in connection.execute(
                       "SELECT id, username, display_name, role_id, active, email FROM auth_users"
                   ).fetchall()]
        posts = [dict(zip(("sequence", "holiday_id", "variant", "language", "content", "model", "created_at"), row))
                 for row in connection.execute(
                     "SELECT sequence, holiday_id, variant, language, content, model, created_at::VARCHAR FROM holiday_posts ORDER BY sequence"
                 ).fetchall()]
        for post in posts:
            # Same content-derived sync ID as three_way_core.normalize (tested), so the
            # Firestore importer and restore keep posts under the IDs the sync expects.
            identity = json.dumps([post[field] for field in ("holiday_id", "variant", "language", "content", "model", "created_at")],
                                  ensure_ascii=False, separators=(",", ":"))
            post["id"] = "hp-" + hashlib.sha256(identity.encode()).hexdigest()[:40]
        meeting_list_rows, meeting_member_rows = meeting_lists.list_records(connection)
        health_profile_rows, health_month_rows = health_log.list_records(connection)
        data = {
            "contacts": list_contacts(connection),
            "holidays": list_holidays(connection),
            "holiday_messages": list_holiday_messages(connection),
            "holiday_posts": posts,
            "canvases": list_canvases(connection),
            "meetings": list_meetings(connection),
            "meeting_recordings": list_meeting_recordings(connection),
            "followup_actions": actions,
            "followup_settings": settings,
            "meeting_lists": meeting_list_rows,
            "meeting_list_members": meeting_member_rows,
            "health_profiles": health_profile_rows,
            "health_months": health_month_rows,
            "calendar_occurrence_states": list_states(connection),
            "contact_links": [{field: link[field] for field in contact_links.FIELDS} for link in contact_links.list_links(connection)],
            "roles": roles,
            "members": members,
        }
    finally:
        connection.close()
    if osint_database:
        osint = duckdb.connect(str(osint_database.resolve(strict=True)), read_only=True)
        try:
            for table in OSINT_TABLES:
                rows = osint.execute(f'SELECT * FROM "{table}"').fetchall()
                columns = [item[0] for item in osint.description]
                data[f"osint_{table}"] = [dict(zip(columns, row)) for row in rows]
        finally:
            osint.close()
    else:
        for table in OSINT_TABLES:
            data[f"osint_{table}"] = []
    output.parent.mkdir(parents=True, exist_ok=True)
    fd = os.open(output, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as stream:
            json.dump(data, stream, ensure_ascii=False, separators=(",", ":"), default=str)
    except BaseException:
        output.unlink(missing_ok=True)
        raise
    counts = {name: len(items) for name, items in data.items()}
    print(json.dumps({"output": str(output), "sha256": hashlib.sha256(output.read_bytes()).hexdigest(), "counts": counts}))
    return counts


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--database", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--osint-database", type=Path)
    args = parser.parse_args()
    export(args.database, args.output, args.osint_database)

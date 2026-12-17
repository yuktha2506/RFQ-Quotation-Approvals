"""Keep stored file paths pointing into the current data folder.

The CAD database keeps full paths (Job.archive_path, Drawing.source_path). When the data folder moves, for example
from D:\\Quotation-Data\\cad-nesting to C:\\Quotation-Data\\cad-nesting, those paths still name the old drive.
At start-up every path whose file is missing is moved to the same "jobs\\<id>\\..." place under STORAGE_DIR, when the
file is there. Paths that still work are left alone."""
import logging
import re
from pathlib import Path

from app.config import STORAGE_DIR
from app.models import Drawing, Job

logger = logging.getLogger(__name__)


def relocated(value, storage_dir=STORAGE_DIR):
    """The same file under storage_dir, or None when the stored path is fine or no copy exists there."""
    if not value or Path(value).exists():
        return None
    parts = [p for p in re.split(r"[\\/]+", str(value)) if p]
    for i in range(len(parts) - 1, -1, -1):
        if parts[i].lower() == "jobs":
            candidate = Path(storage_dir).joinpath("jobs", *parts[i + 1:])
            return str(candidate) if candidate.exists() else None
    return None


def relocate_all(session_factory, storage_dir=STORAGE_DIR):
    """Repair moved paths; returns how many were changed."""
    changed = 0
    with session_factory() as db:
        for model, column in ((Job, "archive_path"), (Drawing, "source_path")):
            for row in db.query(model).filter(getattr(model, column).isnot(None)).yield_per(500):
                new = relocated(getattr(row, column), storage_dir)
                if new:
                    setattr(row, column, new)
                    changed += 1
        if changed:
            db.commit()
    if changed:
        logger.info("Moved %s stored file path(s) into %s", changed, storage_dir)
    return changed

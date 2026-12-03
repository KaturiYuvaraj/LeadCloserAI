"""
Core Web Utilities & Shared Templates
"""
from pathlib import Path
from fastapi.templating import Jinja2Templates

BASE_DIR = Path(__file__).resolve().parent.parent
templates = Jinja2Templates(directory=str(BASE_DIR / "templates"))



def _from_json_list(value):
    """A JSON list of names (or of {"name": ...}) as plain names, for <datalist> options (3 Dec)."""
    import json
    try:
        items = json.loads(value) if isinstance(value, str) else (value or [])
    except ValueError:
        return []
    out = []
    for item in items if isinstance(items, list) else []:
        name = item.get("name") if isinstance(item, dict) else item
        if isinstance(name, str) and name.strip():
            out.append(name.strip()[:120])
    return out[:40]


templates.env.filters["from_json_list"] = _from_json_list

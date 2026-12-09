#!/usr/bin/env python3
"""Record an event's origin in ``event.json`` from its USGS event record.

Automated publications carry the origin in the bundle manifest.  This tool
covers events published before that field existed and manual corrections.
It changes only the ``origin`` object of one existing event.
"""

from __future__ import annotations

import argparse
from datetime import datetime, timezone
import json
from pathlib import Path
import re
from typing import Any, Dict
from urllib.parse import urlencode
from urllib.request import Request, urlopen

import build_site
from event_origin import normalize_origin

USGS_EVENT_QUERY = "https://earthquake.usgs.gov/fdsnws/event/1/query"
_EVENT_ID = re.compile(r"[a-z]{2}[a-z0-9]{4,20}\Z")
_SLUG = re.compile(r"[a-z0-9]+(?:-[a-z0-9]+)*\Z")


def _parse_args(argv=None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--event-slug", required=True, help="Existing website event slug.")
    parser.add_argument("--usgs-id", required=True, help="USGS event ID, for example us6000u18k.")
    parser.add_argument("--feature-file", default=None, help="Read a saved USGS GeoJSON feature instead of requesting it.")
    parser.add_argument("--country-code", default=None, help="ISO 3166-1 alpha-2 country code.")
    parser.add_argument("--country-name", default=None, help="Country display name.")
    parser.add_argument("--as-of", default=None, help="UTC time the values were observed (default: now).")
    parser.add_argument("--build", action="store_true", help="Rebuild static pages afterwards.")
    return parser.parse_args(argv)


def fetch_usgs_feature(event_id: str, timeout: float = 30.0) -> Dict[str, Any]:
    """Request one event's GeoJSON feature from the USGS catalog."""
    url = f"{USGS_EVENT_QUERY}?{urlencode({'eventid': event_id, 'format': 'geojson'})}"
    request = Request(url, headers={"User-Agent": "aphr-briefings-site-tools"})
    with urlopen(request, timeout=timeout) as response:  # noqa: S310 - fixed HTTPS host
        return json.loads(response.read().decode("utf-8"))


def origin_from_usgs_feature(
    feature: Dict[str, Any],
    *,
    country_code: str | None = None,
    country_name: str | None = None,
    as_of: str | None = None,
) -> Dict[str, Any]:
    """Build a normalized origin from a USGS GeoJSON event feature."""
    properties = feature.get("properties")
    geometry = feature.get("geometry")
    if not isinstance(properties, dict) or not isinstance(geometry, dict):
        raise ValueError("USGS feature must contain properties and geometry")
    coordinates = geometry.get("coordinates")
    if not isinstance(coordinates, list) or len(coordinates) < 2:
        raise ValueError("USGS feature must contain point coordinates")
    epoch_ms = properties.get("time")
    if isinstance(epoch_ms, bool) or not isinstance(epoch_ms, (int, float)):
        raise ValueError("USGS feature must contain an origin time")

    time_utc = datetime.fromtimestamp(epoch_ms / 1000, tz=timezone.utc)
    event_id = feature.get("id")
    origin = normalize_origin(
        {
            "source": "usgs",
            "source_url": properties.get("url"),
            "event_id": event_id,
            "time_utc": time_utc.strftime("%Y-%m-%dT%H:%M:%SZ"),
            "latitude": coordinates[1],
            "longitude": coordinates[0],
            "depth_km": coordinates[2] if len(coordinates) > 2 else None,
            "magnitude": properties.get("mag"),
            "magnitude_type": properties.get("magType"),
            "place": properties.get("place"),
            "country_name": country_name,
            "country_code": country_code,
            "pager_alert": properties.get("alert"),
            "as_of": as_of
            or datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        }
    )
    if origin is None:
        raise ValueError("USGS feature does not contain valid coordinates")
    return origin


def set_event_origin(args: argparse.Namespace) -> Path:
    if not _SLUG.fullmatch(args.event_slug):
        raise ValueError("event slug must contain lowercase letters, digits, and single hyphens")
    if not _EVENT_ID.fullmatch(args.usgs_id):
        raise ValueError("USGS event ID must be a network code followed by an event code")
    event_path = build_site.ROOT / "events" / args.event_slug / "event.json"
    if not event_path.is_file():
        raise ValueError("set-event-origin requires an existing event")

    if args.feature_file:
        feature = json.loads(Path(args.feature_file).read_text(encoding="utf-8"))
    else:
        feature = fetch_usgs_feature(args.usgs_id)
    if feature.get("id") != args.usgs_id:
        identifiers = str((feature.get("properties") or {}).get("ids") or "")
        if args.usgs_id not in identifiers.strip(",").split(","):
            raise ValueError("USGS feature does not describe the requested event")

    event = json.loads(event_path.read_text(encoding="utf-8"))
    event["origin"] = origin_from_usgs_feature(
        feature,
        country_code=args.country_code,
        country_name=args.country_name,
        as_of=args.as_of,
    )
    event_path.write_text(
        json.dumps(event, indent=2, ensure_ascii=False) + "\n", encoding="utf-8"
    )
    if args.build:
        build_site.build_site()
    return event_path


def main(argv=None) -> int:
    event_path = set_event_origin(_parse_args(argv))
    print(f"ORIGIN RECORDED {event_path}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

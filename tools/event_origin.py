#!/usr/bin/env python3
"""Validate event origin metadata and assign map regions.

An event's ``origin`` is the small public description of where and when the
hazard occurred: time, coordinates, depth, magnitude, place, country, and the
USGS PAGER alert level.  It arrives in a published bundle manifest as
``event.origin`` or is recorded by ``tools/set_event_origin.py``.  This module
keeps the accepted shape in one place for the publisher, the site builder, and
the backfill tool.
"""

from __future__ import annotations

from datetime import datetime, timezone
import math
from typing import Any, Dict, Mapping

PAGER_ALERT_LEVELS = ("red", "orange", "yellow", "green")

REGIONS = (
    "North America",
    "Mexico, Central America & Caribbean",
    "South America",
    "Europe",
    "Africa",
    "Middle East & Central Asia",
    "East Asia",
    "South & Southeast Asia",
    "Oceania & Pacific",
)

_REGION_COUNTRY_CODES = {
    "North America": "US CA GL BM PM",
    "Mexico, Central America & Caribbean": (
        "MX GT BZ SV HN NI CR PA CU JM HT DO PR BS BB TT AG DM GD KN LC VC "
        "AI AW BQ CW KY GP MQ MS SX TC VG VI BL MF"
    ),
    "South America": "CO VE EC PE BO CL AR UY PY BR GY SR GF FK",
    "Europe": (
        "IS IE GB PT ES FR AD MC BE NL LU DE CH LI AT IT SM VA MT DK NO SE FI "
        "EE LV LT PL CZ SK HU SI HR BA RS ME XK MK AL GR BG RO MD UA BY FO GI "
        "GG JE IM AX SJ"
    ),
    "Africa": (
        "MA DZ TN LY EG EH MR ML NE TD SD SS ER DJ SO ET KE UG TZ RW BI CD CG "
        "GA GQ CM CF NG BJ TG GH CI LR SL GN GW SN GM CV BF ST AO ZM MW MZ ZW "
        "BW NA ZA LS SZ MG KM MU SC RE YT SH"
    ),
    "Middle East & Central Asia": (
        "TR CY SY LB IL PS JO IQ IR SA YE OM AE QA BH KW GE AM AZ KZ UZ TM KG "
        "TJ AF"
    ),
    "East Asia": "CN JP KR KP TW MN HK MO",
    "South & Southeast Asia": (
        "IN PK BD NP BT LK MV MM TH LA KH VN MY SG ID PH BN TL"
    ),
    "Oceania & Pacific": (
        "AU NZ PG FJ VU SB NC TO WS KI TV NR FM MH PW GU MP AS CK NU PF WF TK "
        "PN NF"
    ),
}
_COUNTRY_REGION = {
    code: region
    for region, codes in _REGION_COUNTRY_CODES.items()
    for code in codes.split()
}

def _number(value: Any) -> float | None:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    number = float(value)
    return number if math.isfinite(number) else None


def _text(value: Any) -> str | None:
    if not isinstance(value, str):
        return None
    cleaned = " ".join(value.split())
    return cleaned or None


def _utc_timestamp(value: Any) -> str | None:
    if not isinstance(value, str):
        return None
    text = value.strip()
    if text.endswith(("Z", "z")):
        text = text[:-1] + "+00:00"
    try:
        parsed = datetime.fromisoformat(text)
    except ValueError:
        return None
    if parsed.tzinfo is None or parsed.utcoffset() is None:
        return None
    return parsed.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def normalize_origin(value: Any) -> Dict[str, Any] | None:
    """Return a clean origin, or ``None`` when it cannot place the event.

    Coordinates are required.  Every other field is optional and becomes
    ``None`` when absent or malformed, so a partial origin still maps.
    Unknown keys are dropped.
    """
    if not isinstance(value, Mapping):
        return None
    latitude = _number(value.get("latitude"))
    longitude = _number(value.get("longitude"))
    if latitude is None or longitude is None:
        return None
    if not -90 <= latitude <= 90 or not -180 <= longitude <= 180:
        return None

    country_code = _text(value.get("country_code"))
    if country_code and len(country_code) == 2 and country_code.isalpha():
        country_code = country_code.upper()
    else:
        country_code = None
    alert = (_text(value.get("pager_alert")) or "").lower()
    depth = _number(value.get("depth_km"))
    magnitude = _number(value.get("magnitude"))
    return {
        "source": _text(value.get("source")),
        "source_url": _text(value.get("source_url")),
        "event_id": _text(value.get("event_id")),
        "time_utc": _utc_timestamp(value.get("time_utc")),
        "latitude": round(latitude, 5),
        "longitude": round(longitude, 5),
        "depth_km": None if depth is None else round(depth, 2),
        "magnitude": None if magnitude is None else round(magnitude, 2),
        "magnitude_type": _text(value.get("magnitude_type")),
        "place": _text(value.get("place")),
        "country_name": _text(value.get("country_name")),
        "country_code": country_code,
        "pager_alert": alert if alert in PAGER_ALERT_LEVELS else None,
        "as_of": _utc_timestamp(value.get("as_of")),
    }


def _region_from_coordinates(latitude: float, longitude: float) -> str:
    """Approximate a region for an origin with no resolved country."""
    if 48 <= latitude <= 60 and longitude >= 168:
        return "North America"  # western Aleutian arc
    if longitude <= -30:
        if longitude < -120 and latitude < 30:
            return "Oceania & Pacific"
        if latitude >= 30:
            return "North America"
        if latitude < 7 or (latitude < 12.5 and longitude > -77.5):
            return "South America"
        return "Mexico, Central America & Caribbean"
    if longitude < 60:
        if latitude >= 36 and longitude < 45:
            return "Europe"
        if longitude >= 35 and latitude >= 12:
            return "Middle East & Central Asia"
        return "Africa"
    if longitude < 100:
        if latitude >= 35 and longitude < 90:
            return "Middle East & Central Asia"
        if latitude >= 5:
            return "South & Southeast Asia" if latitude < 35 else "East Asia"
        return "Oceania & Pacific"
    if latitude >= 20 and longitude < 180:
        return "East Asia"
    if longitude < 141 and latitude >= -11:
        return "South & Southeast Asia"
    return "Oceania & Pacific"


def region_for(origin: Mapping[str, Any]) -> str:
    """Return the map region for a normalized origin.

    A resolved country decides the region.  Russia and the United States span
    regions and are split by coordinates.  Origins without a country, usually
    offshore, fall back to an approximate coordinate rule.
    """
    latitude = float(origin["latitude"])
    longitude = float(origin["longitude"])
    code = origin.get("country_code")
    if code == "RU":
        return "Europe" if -30 < longitude < 60 else "East Asia"
    if code == "US" and latitude < 30 and (longitude < -140 or longitude > 130):
        return "Oceania & Pacific"  # Hawaii and Pacific territories
    if code in _COUNTRY_REGION:
        return _COUNTRY_REGION[code]
    return _region_from_coordinates(latitude, longitude)

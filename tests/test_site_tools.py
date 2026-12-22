from __future__ import annotations

import json
from pathlib import Path
import shutil
import sys
import tempfile
import unittest


REPOSITORY_ROOT = Path(__file__).resolve().parents[1]
TOOLS = REPOSITORY_ROOT / "tools"
sys.path.insert(0, str(TOOLS))

import build_site  # noqa: E402
import event_origin  # noqa: E402
import publish_product  # noqa: E402
import set_event_origin  # noqa: E402


class BuildSiteTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temporary_directory = tempfile.TemporaryDirectory()
        self.root = Path(self.temporary_directory.name)
        shutil.copytree(REPOSITORY_ROOT / "templates", self.root / "templates")
        self.original_root = build_site.ROOT
        build_site.ROOT = self.root

    def tearDown(self) -> None:
        build_site.ROOT = self.original_root
        self.temporary_directory.cleanup()

    def test_new_snapshot_only_event_builds_clean_pages(self) -> None:
        event_slug = "example-event-2026"
        product_slug = "snapshot-20260802"
        event_dir = self.root / "events" / event_slug
        product_dir = event_dir / "products" / product_slug
        product_dir.mkdir(parents=True)

        event = {
            "schema_version": "1.0",
            "slug": event_slug,
            "title": "Example Event",
            "event_type": "Earthquake",
            "event_date": "2026-08-02",
            "products": [
                {
                    "slug": product_slug,
                    "title": "Snapshot briefing",
                    "product_type": "snapshot_briefing",
                    "generated_at": "2026-08-02T08:00:00+01:00",
                    "counts": {"sources": 3},
                    "manifest_path": f"products/{product_slug}/manifest.json",
                }
            ],
            "latest_product_slug": product_slug,
        }
        (event_dir / "event.json").write_text(
            json.dumps(event), encoding="utf-8"
        )
        (product_dir / "content.html").write_text(
            '<section id="summary"><h2>Summary</h2></section>\n',
            encoding="utf-8",
        )
        (product_dir / "manifest.json").write_text(
            json.dumps(
                {
                    "product_type": "snapshot_briefing",
                    "generated_at": "2026-08-02T08:00:00+01:00",
                    "counts": {"sources": 3},
                    "sections": [{"id": "summary", "title": "Summary"}],
                }
            ),
            encoding="utf-8",
        )

        build_site.build_site()

        event_page = (event_dir / "index.html").read_text(encoding="utf-8")
        self.assertIn("Time<span>unavailable</span>", event_page)
        self.assertIn("Generated Aug 2, 2026 07:00 UTC", event_page)
        for page in self.root.rglob("index.html"):
            html = page.read_text(encoding="utf-8")
            self.assertNotRegex(html, r"{{\s*[a-z][a-z0-9_]*\s*}}")
            for line_number, line in enumerate(html.splitlines(), start=1):
                self.assertEqual(
                    line,
                    line.rstrip(),
                    f"trailing whitespace in {page}:{line_number}",
                )

    def test_template_rejects_missing_values(self) -> None:
        template = self.root / "templates" / "incomplete.html"
        template.write_text("{{ known }} {{ missing }}\n", encoding="utf-8")

        with self.assertRaisesRegex(ValueError, "missing"):
            build_site._template("incomplete.html", {"known": "value"})

    def test_aware_datetimes_are_displayed_in_utc(self) -> None:
        value = "2026-08-01T23:30:00-07:00"
        self.assertEqual(
            build_site._format_timeline_date(value),
            "Aug<span>2, 2026</span>",
        )
        self.assertEqual(
            build_site._format_generated(value),
            "Aug 2, 2026 06:30 UTC",
        )
        self.assertEqual(
            build_site._sort_datetime(value),
            "2026-08-02T06:30:00+00:00",
        )


class PublishProductTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temporary_directory = tempfile.TemporaryDirectory()
        self.root = Path(self.temporary_directory.name) / "site"
        (self.root / "events").mkdir(parents=True)
        self.original_root = publish_product.ROOT
        publish_product.ROOT = self.root
        self.original_build_root = build_site.ROOT
        build_site.ROOT = self.root
        shutil.copytree(REPOSITORY_ROOT / "templates", self.root / "templates")

    def tearDown(self) -> None:
        publish_product.ROOT = self.original_root
        build_site.ROOT = self.original_build_root
        self.temporary_directory.cleanup()

    def make_bundle(self, name="bundle", **metadata) -> Path:
        bundle = Path(self.temporary_directory.name) / name
        bundle.mkdir()
        (bundle / "content.html").write_text("<p>Evidence-grounded report.</p>\n", encoding="utf-8")
        manifest = {
            "product_type": "snapshot_briefing",
            "event_date": "2026-10-09",
            "generated_at": "2026-10-11T18:00:00Z",
            "snapshot": {"snapshot_time": "2026-10-11T17:00:00Z"},
            "counts": {"sources": 3},
            **metadata,
        }
        (bundle / "manifest.json").write_text(json.dumps(manifest), encoding="utf-8")
        (bundle / "assets").mkdir()
        (bundle / "assets" / "figure.svg").write_text("<svg></svg>", encoding="utf-8")
        return bundle

    def publish_bundle(self, bundle: Path, slug: str, *options: str) -> Path:
        args = publish_product._parse_args([
            "--bundle", str(bundle), "--event-slug", "example-event",
            "--product-slug", slug, *options,
        ])
        return publish_product.publish(args)

    def site_files(self) -> dict[str, bytes]:
        return {str(path.relative_to(self.root)): path.read_bytes() for path in self.root.rglob("*") if path.is_file()}

    def test_review_is_explicit_and_not_inferred_from_bundle(self) -> None:
        bundle = self.make_bundle(expert_review={"reviewers": ["Invented reviewer"]})
        product = self.publish_bundle(bundle, "initial", "--build")
        event = json.loads((product.parent.parent / "event.json").read_text())
        self.assertNotIn("expert_review", event["products"][0])
        self.assertNotIn("Expert reviewed", (product / "index.html").read_text())
        self.assertNotIn("review.js", (product / "index.html").read_text())
        self.assertNotIn("Invented reviewer", (product / "index.html").read_text())

        reviewed = self.publish_bundle(bundle, "reviewed-first-release", "--expert-reviewer", "Selim", "--build")
        html = (reviewed / "index.html").read_text()
        self.assertIn('data-expert-review><summary', html)
        self.assertIn("Expert reviewed</summary>", html)
        self.assertIn("<li>Selim</li>", html)
        self.assertIn("review.js", html)
        self.assertNotIn("Revised following", html)

    def test_revision_preserves_bundles_and_redirects_old_pages(self) -> None:
        bundle = self.make_bundle()
        original = self.publish_bundle(bundle, "original", "--build")
        unrelated = self.publish_bundle(bundle, "other-snapshot", "--build")
        unrelated_page = (unrelated / "index.html").read_bytes()
        original_bundle = {str(path.relative_to(original)): path.read_bytes() for path in original.rglob("*") if path.is_file() and path.name != "index.html"}
        revised = self.publish_bundle(
            bundle, "refined-v1", "--supersedes", "original",
            "--product-title", "Snapshot briefing · Oct 11, 2026 17:00 UTC · Revised",
            "--expert-reviewer", "Selim <Expert>", "--expert-reviewer", "A & B",
            "--expert-reviewer-url", "Selim <Expert>=https://example.org/profile?a=1&b=2",
            "--review-note", '<script>alert("review")</script>', "--build",
        )
        event = json.loads((revised.parent.parent / "event.json").read_text())
        self.assertEqual(len(event["products"]), 3)
        self.assertEqual(event["latest_product_slug"], "refined-v1")
        revision_entry = next(item for item in event["products"] if item["slug"] == "refined-v1")
        self.assertEqual(revision_entry["expert_review"]["reviewers"], ["Selim <Expert>", "A & B"])
        revised_html = (revised / "index.html").read_text()
        self.assertIn("Selim &lt;Expert&gt;</a>", revised_html)
        self.assertIn("<li>A &amp; B</li>", revised_html)
        self.assertIn('href="https://example.org/profile?a=1&amp;b=2"', revised_html)
        self.assertNotIn('role="tooltip"', revised_html)
        self.assertNotIn("· Revised", revised_html)
        self.assertNotIn('<script>alert("review")</script>', revised_html)
        self.assertNotIn('href="../original/"', revised_html)
        original_html = (original / "index.html").read_text()
        self.assertIn('rel="canonical" href="../refined-v1/"', original_html)
        self.assertIn('http-equiv="refresh" content="0; url=../refined-v1/"', original_html)
        self.assertIn('href="../refined-v1/">Open briefing', original_html)
        event_html = (revised.parent.parent / "index.html").read_text()
        self.assertEqual(event_html.count('class="timeline-item product-timeline-item'), 2)
        self.assertNotIn('href="products/original/"', event_html)
        self.assertNotIn("Previous version", event_html)
        self.assertNotIn("Revised", event_html)
        self.assertIn("2 snapshots", (self.root / "index.html").read_text())
        self.assertIn("site.css?v=20261011-review2", revised_html)
        self.assertIn("site.css?v=20261011-review2", event_html)
        self.assertEqual(unrelated_page, (unrelated / "index.html").read_bytes())
        self.assertEqual(original_bundle, {str(path.relative_to(original)): path.read_bytes() for path in original.rglob("*") if path.is_file() and path.name != "index.html"})
        self.assertNotIn("expert_review", json.loads((revised / "manifest.json").read_text()))

        # Repeated imports cannot silently change editorial metadata or bundles.
        before = self.site_files()
        with self.assertRaises((ValueError, FileExistsError)):
            self.publish_bundle(bundle, "refined-v1", "--supersedes", "original", "--expert-reviewer", "Someone else")
        self.assertEqual(before, self.site_files())

        self.publish_bundle(bundle, "refined-v2", "--supersedes", "refined-v1", "--expert-reviewer", "Selim", "--build")
        self.assertIn('href="../refined-v2/"', (original / "index.html").read_text())
        self.assertIn('href="../refined-v2/"', (revised / "index.html").read_text())

    def test_event_header_follows_the_latest_snapshot_counts(self) -> None:
        def counts(sources, cited, total):
            return {"sources": sources, "facts_cited": cited, "facts_total": total}

        first = self.make_bundle("first", counts=counts(16, 22, 115))
        page = self.publish_bundle(first, "first", "--build").parent.parent / "index.html"
        self.assertIn("22/115 facts cited", page.read_text())

        later = self.make_bundle(
            "later", counts=counts(15, 17, 150), snapshot={"snapshot_time": "2026-10-12T17:00:00Z"}
        )
        self.publish_bundle(later, "later", "--build")
        self.assertIn("17/150 facts cited", page.read_text())
        self.assertIn("15 sources", page.read_text())
        self.assertNotIn("22/115 facts cited", page.read_text().split("timeline", 1)[0])

        # A hand-written header text stays as written.
        self.publish_bundle(later, "third", "--event-meta", "Field team deployed", "--build")
        self.assertIn("Field team deployed", page.read_text())

    def test_invalid_review_metadata_creates_no_publication_files(self) -> None:
        bundle = self.make_bundle()
        self.publish_bundle(bundle, "original")
        before = self.site_files()
        cases = [
            ("--expert-reviewer", "  "),
            ("--review-note", "No reviewer"),
            ("--expert-reviewer", "Selim", "--review-note", " "),
            ("--expert-reviewer", "Selim", "--expert-reviewer-url", "Selim=javascript:alert(1)"),
            ("--expert-reviewer", "Selim", "--expert-reviewer-url", "Other=https://example.org"),
            ("--expert-reviewer", "Selim", "--expert-reviewer-url", "Selim=//example.org"),
            ("--expert-reviewer", "Selim", "--expert-reviewer-url", "Selim=https://exam ple.org"),
            ("--expert-reviewer", "Selim", "--expert-reviewer-url", "Selim=https://[invalid"),
            ("--supersedes", "missing-in-this-event"),
            ("--supersedes", "revision"),
            ("--supersedes", "../another-event/original"),
        ]
        for options in cases:
            with self.subTest(options=options):
                with self.assertRaises(ValueError):
                    self.publish_bundle(bundle, "revision", *options)
                self.assertEqual(before, self.site_files())
        for name, metadata in [
            ("later", {"snapshot": {"snapshot_time": "2026-10-12T17:00:00Z"}}),
            ("different-type", {"product_type": "temporal_recon"}),
        ]:
            with self.subTest(name=name):
                mismatched = self.make_bundle(name, **metadata)
                with self.assertRaises(ValueError):
                    self.publish_bundle(mismatched, "revision", "--supersedes", "original")
                self.assertEqual(before, self.site_files())

    def test_update_review_changes_only_editorial_metadata(self) -> None:
        bundle = self.make_bundle()
        product_dir = self.publish_bundle(bundle, "initial", "--build")
        before = self.site_files()
        event_path = product_dir.parent.parent / "event.json"
        original_event = json.loads(event_path.read_text())
        args = publish_product._parse_args([
            "--update-review", "--event-slug", "example-event", "--product-slug", "initial",
            "--expert-reviewer", "Mehmet Selim Gunay", "--expert-reviewer", "Khalid M. Mosalam",
            "--expert-reviewer-url", "Mehmet Selim Gunay=https://scholar.google.com/citations?user=wlpfjKUAAAAJ&hl=en",
        ])
        publish_product.publish(args)
        changed = [name for name, data in before.items() if self.site_files()[name] != data]
        self.assertEqual(changed, ["events/example-event/event.json"])
        updated_event = json.loads(event_path.read_text())
        review = updated_event["products"][0].pop("expert_review")
        self.assertEqual(review["reviewers"], ["Mehmet Selim Gunay", "Khalid M. Mosalam"])
        self.assertEqual(set(review["reviewer_links"]), {"Mehmet Selim Gunay"})
        self.assertEqual(updated_event, original_event)
        before_invalid = self.site_files()
        args.expert_reviewer_url = ["Mehmet Selim Gunay=data:text/html,unsafe"]
        with self.assertRaises(ValueError):
            publish_product.publish(args)
        self.assertEqual(before_invalid, self.site_files())

    def test_update_review_rejects_unrelated_changes(self) -> None:
        bundle = self.make_bundle()
        self.publish_bundle(bundle, "initial")
        before = self.site_files()
        for options in [
            ["--bundle", str(bundle)], ["--supersedes", "initial"],
            ["--product-title", "Changed"], ["--event-type", "Earthquake"],
            ["--set-latest"], ["--event-date", "2026-01-01"],
        ]:
            with self.subTest(options=options):
                args = publish_product._parse_args([
                    "--update-review", "--event-slug", "example-event", "--product-slug", "initial",
                    "--expert-reviewer", "Selim", *options,
                ])
                with self.assertRaises(ValueError):
                    publish_product.publish(args)
                self.assertEqual(before, self.site_files())

    def test_bad_hand_edited_profile_url_is_not_rendered_as_link(self) -> None:
        html = build_site._render_expert_review({
            "slug": "snapshot", "expert_review": {
                "reviewers": ["Selim <Expert>"],
                "reviewer_links": {"Selim <Expert>": "javascript:alert(1)"},
            },
        })
        self.assertIn("<li>Selim &lt;Expert&gt;</li>", html)
        self.assertIn("<details", html)
        self.assertNotIn("href=", html)

    def test_product_destination_rejects_unsafe_slugs(self) -> None:
        for slug in ("../outside", "/tmp/outside", "Uppercase", "two--hyphens"):
            with self.subTest(slug=slug):
                with self.assertRaises(ValueError):
                    publish_product._product_destination(slug, "snapshot-20260802")
                with self.assertRaises(ValueError):
                    publish_product._product_destination("safe-event", slug)

    def test_product_destination_rejects_symlink_escape(self) -> None:
        outside = Path(self.temporary_directory.name) / "outside"
        outside.mkdir()
        (self.root / "events" / "escaped-event").symlink_to(
            outside, target_is_directory=True
        )

        with self.assertRaisesRegex(ValueError, "escapes"):
            publish_product._product_destination(
                "escaped-event", "snapshot-20260802"
            )

    def test_copy_bundle_never_replaces_existing_product(self) -> None:
        bundle = Path(self.temporary_directory.name) / "bundle"
        bundle.mkdir()
        (bundle / "content.html").write_text("new\n", encoding="utf-8")
        (bundle / "manifest.json").write_text("{}\n", encoding="utf-8")
        destination = self.root / "events" / "event" / "products" / "snapshot"
        destination.mkdir(parents=True)
        sentinel = destination / "content.html"
        sentinel.write_text("original\n", encoding="utf-8")

        with self.assertRaises(FileExistsError):
            publish_product._copy_bundle(bundle, destination)

        self.assertEqual(sentinel.read_text(encoding="utf-8"), "original\n")


ORIGIN = {
    "source": "usgs",
    "source_url": "https://earthquake.usgs.gov/earthquakes/eventpage/us6000u18k",
    "time_utc": "2026-10-09T17:56:05Z",
    "latitude": 7.6069,
    "longitude": -80.7566,
    "depth_km": 10.0,
    "magnitude": 7.7,
    "magnitude_type": "mww",
    "place": "10 km WSW of Pitaloza Arriba, Panama",
    "country_name": None,
    "country_code": None,
    "pager_alert": "orange",
}


class EventOriginTests(unittest.TestCase):
    def test_normalize_keeps_known_fields_and_requires_coordinates(self) -> None:
        origin = event_origin.normalize_origin(
            {**ORIGIN, "country_code": "pa", "pager_alert": "ORANGE", "query_plan": "private"}
        )
        self.assertEqual(origin["country_code"], "PA")
        self.assertEqual(origin["pager_alert"], "orange")
        self.assertEqual(origin["time_utc"], "2026-10-09T17:56:05Z")
        self.assertNotIn("query_plan", origin)
        self.assertIsNone(origin["as_of"])

        for bad in (
            None,
            "text",
            {**ORIGIN, "latitude": 91},
            {**ORIGIN, "longitude": True},
            {**ORIGIN, "latitude": float("nan")},
            {key: value for key, value in ORIGIN.items() if key != "longitude"},
        ):
            self.assertIsNone(event_origin.normalize_origin(bad))

    def test_normalize_tolerates_missing_optional_values(self) -> None:
        origin = event_origin.normalize_origin(
            {"latitude": 1, "longitude": 2, "pager_alert": "purple", "time_utc": "2026-10-09 17:56"}
        )
        self.assertEqual((origin["latitude"], origin["longitude"]), (1.0, 2.0))
        self.assertIsNone(origin["pager_alert"])
        self.assertIsNone(origin["time_utc"])
        self.assertIsNone(origin["magnitude"])

    def test_region_uses_country_then_coordinates(self) -> None:
        def region(latitude, longitude, code=None):
            return event_origin.region_for(
                {"latitude": latitude, "longitude": longitude, "country_code": code}
            )

        self.assertEqual(region(7.6, -80.8, "PA"), "Mexico, Central America & Caribbean")
        self.assertEqual(region(53.7, 158.0, "RU"), "East Asia")
        self.assertEqual(region(55.8, 37.6, "RU"), "Europe")
        self.assertEqual(region(19.4, -155.3, "US"), "Oceania & Pacific")
        # No resolved country: offshore origins fall back to coordinates.
        self.assertEqual(region(51.8, 177.1), "North America")
        self.assertEqual(region(4.9, -76.3), "South America")
        self.assertEqual(region(37.5, 137.3), "East Asia")
        self.assertEqual(region(-8.3, 121.3), "South & Southeast Asia")
        self.assertEqual(region(-13.7, 172.2), "Oceania & Pacific")
        self.assertEqual(region(30.3, 32.6), "Africa")
        self.assertEqual(region(38.0, 23.7), "Europe")
        for name in {region(lat, lon) for lat in range(-80, 81, 20) for lon in range(-180, 181, 20)}:
            self.assertIn(name, event_origin.REGIONS)


class EventMapTests(unittest.TestCase):
    setUp = PublishProductTests.setUp
    tearDown = PublishProductTests.tearDown
    make_bundle = PublishProductTests.make_bundle
    publish_bundle = PublishProductTests.publish_bundle

    def event(self) -> dict:
        return json.loads((self.root / "events" / "example-event" / "event.json").read_text())

    def features(self) -> list:
        data = json.loads((self.root / "data" / "events.geojson").read_text())
        self.assertEqual(data["type"], "FeatureCollection")
        return data["features"]

    def test_publish_records_origin_and_builds_the_map(self) -> None:
        bundle = self.make_bundle(event={"event_id": "us6000u18k", "origin": dict(ORIGIN)})
        self.publish_bundle(bundle, "first", "--event-title", "Example <Event>", "--build")

        origin = self.event()["origin"]
        self.assertEqual(origin["event_id"], "us6000u18k")
        self.assertEqual(origin["as_of"], "2026-10-11T17:00:00Z")
        self.assertEqual(origin["pager_alert"], "orange")

        (feature,) = self.features()
        self.assertEqual(feature["geometry"], {"type": "Point", "coordinates": [-80.7566, 7.6069]})
        properties = feature["properties"]
        self.assertEqual(properties["href"], "events/example-event/")
        self.assertEqual(properties["region"], "Mexico, Central America & Caribbean")
        self.assertEqual(properties["magnitude"], 7.7)
        self.assertEqual(properties["snapshots"], 1)
        self.assertFalse(properties["expert_reviewed"])

        page = (self.root / "map" / "index.html").read_text()
        # A copy of the map on another host links to the briefings on the
        # public site, which the page names for the script and the fallback.
        site = build_site.PUBLIC_SITE_URL
        self.assertIn(f'data-site-root="../" data-site-url="{site}"', page)
        self.assertIn(f'href="{site}events/example-event/">Example &lt;Event&gt;</a>', page)
        self.assertIn(f'<a href="{site}">Back to APHR Events</a>', page)
        self.assertIn("../data/events.geojson?v=", page)
        self.assertNotIn("{{", page)

    def test_later_snapshot_updates_origin_but_earlier_one_does_not(self) -> None:
        first = self.make_bundle("first", event={"event_id": "us1", "origin": dict(ORIGIN)})
        self.publish_bundle(first, "first")
        event_path = self.root / "events" / "example-event" / "event.json"
        event = self.event()
        event["origin"].update({"country_code": "PA", "country_name": "Panama"})
        event_path.write_text(json.dumps(event), encoding="utf-8")

        later = self.make_bundle(
            "later",
            snapshot={"snapshot_time": "2026-10-12T17:00:00Z"},
            event={"event_id": "us1", "origin": {**ORIGIN, "magnitude": 7.8, "pager_alert": "red"}},
        )
        self.publish_bundle(later, "later")
        origin = self.event()["origin"]
        self.assertEqual((origin["magnitude"], origin["pager_alert"]), (7.8, "red"))
        self.assertEqual(origin["as_of"], "2026-10-12T17:00:00Z")
        # A bundle that could not resolve the country keeps the recorded one.
        self.assertEqual((origin["country_code"], origin["country_name"]), ("PA", "Panama"))

        earlier = self.make_bundle(
            "earlier",
            snapshot={"snapshot_time": "2026-10-10T17:00:00Z"},
            event={"event_id": "us1", "origin": {**ORIGIN, "magnitude": 7.0}},
        )
        self.publish_bundle(earlier, "earlier")
        self.assertEqual(self.event()["origin"]["magnitude"], 7.8)

    def test_bundle_without_origin_keeps_event_on_the_list_without_a_point(self) -> None:
        self.publish_bundle(self.make_bundle(), "first", "--build")
        self.assertNotIn("origin", self.event())
        (feature,) = self.features()
        self.assertIsNone(feature["geometry"])
        self.assertIsNone(feature["properties"]["region"])

        malformed = self.make_bundle(
            "malformed",
            snapshot={"snapshot_time": "2026-10-12T17:00:00Z"},
            event={"origin": {**ORIGIN, "latitude": 123}},
        )
        self.publish_bundle(malformed, "second", "--build")
        self.assertNotIn("origin", self.event())

    def test_map_output_is_deterministic_and_counts_current_products(self) -> None:
        bundle = self.make_bundle(event={"event_id": "us1", "origin": dict(ORIGIN)})
        self.publish_bundle(bundle, "original", "--build")
        self.publish_bundle(
            bundle, "revised", "--supersedes", "original", "--expert-reviewer", "Selim", "--build"
        )
        (feature,) = self.features()
        self.assertEqual(feature["properties"]["snapshots"], 1)
        self.assertTrue(feature["properties"]["expert_reviewed"])

        outputs = [self.root / "data" / "events.geojson", self.root / "map" / "index.html"]
        before = [path.read_bytes() for path in outputs]
        build_site.build_site()
        self.assertEqual(before, [path.read_bytes() for path in outputs])

    def test_set_event_origin_reads_a_usgs_feature(self) -> None:
        self.publish_bundle(self.make_bundle(), "first")
        feature = {
            "id": "us6000u18k",
            "properties": {
                "mag": 7.7,
                "magType": "mww",
                "place": "10 km WSW of Pitaloza Arriba, Panama",
                "time": 1791568565537,
                "url": "https://earthquake.usgs.gov/earthquakes/eventpage/us6000u18k",
                "alert": "orange",
                "ids": ",us6000u18k,pt26282000,",
            },
            "geometry": {"type": "Point", "coordinates": [-80.7566, 7.6069, 10]},
        }
        feature_file = Path(self.temporary_directory.name) / "feature.json"
        feature_file.write_text(json.dumps(feature), encoding="utf-8")

        def run(*options: str) -> None:
            set_event_origin.set_event_origin(
                set_event_origin._parse_args(
                    ["--event-slug", "example-event", "--feature-file", str(feature_file), *options]
                )
            )

        run("--usgs-id", "pt26282000", "--country-code", "PA", "--country-name", "Panama",
            "--as-of", "2026-12-08T00:00:00Z", "--build")
        origin = self.event()["origin"]
        self.assertEqual(origin["time_utc"], "2026-10-09T17:56:05Z")
        self.assertEqual((origin["latitude"], origin["longitude"], origin["depth_km"]), (7.6069, -80.7566, 10.0))
        self.assertEqual((origin["pager_alert"], origin["country_code"]), ("orange", "PA"))
        self.assertEqual(origin["as_of"], "2026-12-08T00:00:00Z")
        self.assertEqual(len(self.event()["products"]), 1)
        self.assertEqual(self.features()[0]["properties"]["country"], "Panama")

        with self.assertRaises(ValueError):
            run("--usgs-id", "us7000zzzz")
        with self.assertRaises(ValueError):
            set_event_origin.set_event_origin(
                set_event_origin._parse_args(
                    ["--event-slug", "missing-event", "--usgs-id", "us6000u18k",
                     "--feature-file", str(feature_file)]
                )
            )


if __name__ == "__main__":
    unittest.main()

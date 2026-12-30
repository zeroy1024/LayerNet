"""Check Cargo dependency edges and a few concrete module ownership rules."""
import json
import re
import subprocess
import unittest
from pathlib import Path


ROOT = Path(__file__).resolve().parents[2]
SERVER = ROOT / "crates/layernet-server/src"


class EngineBoundaryTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        raw = subprocess.check_output(
            ["cargo", "metadata", "--format-version", "1", "--no-deps", "--locked", "--offline"],
            cwd=ROOT,
        )
        # Cargo reports the package name separately from its local import alias.
        cls.dependencies = {
            package["name"]: {dep["name"] for dep in package["dependencies"]}
            for package in json.loads(raw)["packages"]
        }

    def test_only_adapter_links_upstream(self):
        for upstream in ("easytier-core", "easytier-proto"):
            users = {name for name, deps in self.dependencies.items() if upstream in deps}
            self.assertEqual(users, {"layernet-easytier"}, upstream)

    def test_domain_is_independent_of_runtime_and_adapters(self):
        blocked = {"tokio", "axum", "sqlx", "prost", "layernet-server", "layernet-easytier"}
        self.assertEqual(self.dependencies["layernet-core"] & blocked, set())

    def test_shared_contract_has_one_owner(self):
        for consumer in ("layernet-server", "layernet-easytier"):
            self.assertIn("layernet-core", self.dependencies[consumer], consumer)
        self.assertNotIn("layernet-server", self.dependencies["layernet-easytier"])


def module_sources(path):
    """Include both Rust layouts (foo.rs plus foo/*, or foo/mod.rs)."""
    for file in [path.with_suffix(".rs"), *sorted(path.rglob("*.rs"))]:
        if file.is_file():
            yield file


class ServerBoundaryTest(unittest.TestCase):
    def check_edges(self, paths, blocked):
        for path in paths:
            with self.subTest(module=str(path.relative_to(ROOT))):
                code = re.sub(r"(?m)^\s*//[^\n]*", "", path.read_text())
                self.assertNotRegex(code, blocked)

    def test_http_uses_services_for_storage_and_sessions(self):
        self.check_edges(
            [*module_sources(SERVER / "api"), SERVER / "maintenance/http.rs"],
            r"\b(?:database|sqlx)\b|\.\s*(?:db|sessions|traffic_history|lock|try_lock)\b",
        )

    def test_application_and_domain_do_not_depend_on_handlers(self):
        self.check_edges(
            [*module_sources(SERVER / "application"), *module_sources(SERVER / "domain")],
            r"\bapi\s*::|\bcrate\s*::\s*api\b|\baxum\s*::\s*(?:extract|response|routing|Json|Router)\b",
        )
        self.check_edges(
            module_sources(SERVER / "domain"),
            r"\b(?:control|application|database|sqlx)\s*::|\.\s*(?:db|sessions)\b",
        )

    def test_raw_session_table_is_private_to_control(self):
        outside = sorted(set(SERVER.rglob("*.rs")) - set(module_sources(SERVER / "control")))
        self.check_edges(outside, r"\.\s*sessions\s*\.\s*(?:lock|table|lifecycle)\b")
        # Fail even when the public accessor has no callers yet.
        self.check_edges(
            [SERVER / "control/session.rs"],
            r"\bpub(?:\(crate\))?\s+(?:async\s+fn\s+lock\b|(?:table|lifecycle)\s*:)",
        )

    def test_topology_uses_adapter_compatibility(self):
        adapter = ROOT / "crates/layernet-easytier/src"
        self.check_edges(
            [p for p in module_sources(adapter / "telemetry") if p.name != "tests.rs"],
            r'"\d+\.\d+\.\d+[^"]*"|\.\s*version\s*\.\s*(?:split|starts_with)\s*\(',
        )


if __name__ == "__main__":
    unittest.main(verbosity=2)

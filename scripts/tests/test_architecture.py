"""Check declared workspace dependency edges, including renamed dependencies."""
import json
import subprocess
import unittest
from pathlib import Path


class EngineBoundaryTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        raw = subprocess.check_output(
            ["cargo", "metadata", "--format-version", "1", "--no-deps", "--locked", "--offline"],
            cwd=Path(__file__).resolve().parents[2],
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


if __name__ == "__main__":
    unittest.main(verbosity=2)

import unittest

from ..release import release_info, version


class ReleasePolicy(unittest.TestCase):
    def test_project_version(self):
        self.assertEqual(release_info(version(), [])["version"], version()[1:])

    def test_stable_channels(self):
        self.assertEqual(release_info("v0.1.0", [])["aliases"], "0.1 latest")
        existing = ["v1.0.2", "v1.10.0", "v2.0.0-rc.1"]
        self.assertEqual(release_info("v1.11.0", existing)["aliases"], "1.11 latest")
        self.assertEqual(release_info("v1.9.9", existing)["aliases"], "1.9")
        self.assertEqual(release_info("v1.0.1", existing)["aliases"], "")
        self.assertEqual(release_info("v1.0.3", existing)["latest"], "false")

    def test_prereleases(self):
        for suffix in ("alpha.1", "beta.2", "rc.3"):
            info = release_info("v1.0.0-" + suffix, [])
            self.assertEqual(info["prerelease"], "true")
            self.assertEqual(info["latest"], "false")
            self.assertEqual(info["aliases"], "")

    def test_invalid_or_existing(self):
        for tag in ("latest", "v1.0", "v1.02.0", "v1.0.0-rc", "v1.0.0+abc", "v1.0.0", "v1.0.0\nx=1"):
            with self.assertRaises(ValueError, msg=tag):
                release_info(tag, ["v1.0.0"])

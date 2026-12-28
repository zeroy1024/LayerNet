"""Locate exactly the freshly built test binary in the isolated test volume."""
import json
import subprocess

result = subprocess.run(["cargo", "test", "--locked", "-p", "layernet-server", "--no-run",
                         "--message-format=json-render-diagnostics"], stdout=subprocess.PIPE,
                        text=True, check=True)
binary, = [record["executable"] for record in map(json.loads, result.stdout.splitlines())
           if record.get("executable") and record.get("profile", {}).get("test")]
print(binary)

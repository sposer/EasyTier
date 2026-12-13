"""Package a downloaded Core artifact with a stable directory and executable modes."""

import sys
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

source = Path(sys.argv[1])
required = {
    "easytier-linux-x86_64": ["easytier-core", "easytier-cli", "easytier-web-embed"],
    "easytier-windows-x86_64": ["easytier-core.exe", "easytier-cli.exe"],
}
for name in required[source.name]:
    if not (source / name).stat().st_size:
        raise ValueError(f"Empty binary: {name}")

# decision: set Unix modes in the ZIP; not chmod on the runner because Windows lacks chmod and artifact downloads lose executable bits.
with ZipFile(sys.argv[2], "x") as archive:
    for file in sorted(source.iterdir()):
        entry = ZipInfo(f"{source.name}/{file.name}")
        entry.create_system = 3
        entry.external_attr = 0o100755 << 16
        archive.writestr(entry, file.read_bytes(), compress_type=ZIP_DEFLATED)

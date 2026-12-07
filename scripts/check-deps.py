import fnmatch
import json
import sys
from pathlib import Path

import pefile
from elftools.elf.dynamic import DynamicSection
from elftools.elf.elffile import ELFFile

PE_MAGIC = b"MZ"
ELF_MAGIC = b"\x7fELF"


def imports(path):
    with open(path, "rb") as f:
        magic = f.read(4)
    if magic[:2] == PE_MAGIC:
        pe = pefile.PE(str(path), fast_load=True)
        pe.parse_data_directories(
            directories=[pefile.DIRECTORY_ENTRY[d] for d in ("IMAGE_DIRECTORY_ENTRY_IMPORT", "IMAGE_DIRECTORY_ENTRY_DELAY_IMPORT")]
        )
        entries = getattr(pe, "DIRECTORY_ENTRY_IMPORT", []) + getattr(pe, "DIRECTORY_ENTRY_DELAY_IMPORT", [])
        return {e.dll.decode().lower() for e in entries}
    if magic == ELF_MAGIC:
        with open(path, "rb") as f:
            elf = ELFFile(f)
            return {
                tag.needed
                for section in elf.iter_sections()
                if isinstance(section, DynamicSection)
                for tag in section.iter_tags()
                if tag.entry.d_tag == "DT_NEEDED"
            }
    return None


def binaries(root):
    files = [root] if root.is_file() else [p for p in root.rglob("*") if p.is_file() and not p.is_symlink()]
    for path in files:
        found = imports(path)
        if found is not None:
            yield path, found


def main():
    allowlist, name, *roots = sys.argv[1:]
    allowed = [p.lower() for p in json.loads(Path(allowlist).read_text())[name]]
    found = {}
    shipped = set()
    for root in map(Path, roots):
        if root.is_dir():
            shipped |= {p.name.lower() for p in root.rglob("*")}
        for path, libs in binaries(root):
            found[path] = libs
    if not found:
        raise SystemExit(f"{name}: no binaries found in {' '.join(roots)}")
    unexpected = {}
    for path, libs in sorted(found.items()):
        print(f"{path}: {' '.join(sorted(libs)) or '(none)'}")
        extra = {lib for lib in libs if lib.lower() not in shipped and not any(fnmatch.fnmatch(lib.lower(), p) for p in allowed)}
        if extra:
            unexpected[path] = extra
    if unexpected:
        for path, extra in unexpected.items():
            print(f"::error::{path.name} needs {', '.join(sorted(extra))}, which is not in {name} in {allowlist}")
        raise SystemExit(1)
    print(f"{name}: all dependencies are allowed")


if __name__ == "__main__":
    main()

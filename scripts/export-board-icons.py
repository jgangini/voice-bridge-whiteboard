"""Copy the prepared svg-icon-assets catalog into Voice Bridge's build inputs."""

import argparse
from collections import Counter
import hashlib
import json
from pathlib import Path
import re
import sys
import xml.etree.ElementTree as ET


UI = Path(__file__).resolve().parents[1] / "desktop" / "ui"
DESTINATION = UI / "public" / "board-icons" / "catalog"
INDEX = UI / "src" / "boardIconCatalog.json"
ADDITIONS = UI / "boardIconAdditions.json"
THEMES = ("dark", "default", "light")
LIBRARIES = ("oci", "aws", "azure", "gcp", "lucide", "skill-icons")


def sha256(data):
    return hashlib.sha256(data).hexdigest()


def write_asset(path, content, check):
    if path.exists():
        if path.read_bytes() != content:
            raise ValueError(f"Packaged asset differs from the catalog: {path}")
        return
    if check:
        raise FileNotFoundError(f"Missing packaged asset: {path}")
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("xb") as stream:
        stream.write(content)


def write_catalog(path, content, check):
    if check:
        if path.read_bytes() != content:
            raise ValueError(f"Packaged catalog differs from the skill: {path}")
        return
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_suffix(".tmp")
    with temporary.open("xb") as stream:
        stream.write(content)
    temporary.replace(path)


def remove_oci_underlay(root):
    paths = root.findall(".//{http://www.w3.org/2000/svg}path")
    if len(paths) < 2:
        return None
    first = paths[0]
    fill = first.get("fill", "").lower()
    stroke = first.get("stroke", "none").lower()
    # Oracle's off-white backplates precede the service artwork. Database Migration
    # also has a white copy of the outer contour behind the path with cutouts.
    backplate = fill in {"#fbf9f8", "#fcfbfa"} and stroke == "none"
    outer_contour = first.get("d", "").partition("z")[0] + "z"
    duplicate = fill == stroke == "#ffffff" and any(
        path.get("d", "").startswith(outer_contour) and path.get("fill", "").lower() != fill for path in paths[1:]
    )
    if not (backplate or duplicate):
        return None
    parent = next(node for node in root.iter() if first in node)
    parent.remove(first)
    return {"kind": "oci-white-underlay", "tag": "path", "fill": first.get("fill")}


def prepare_assets(library, entry, asset_path, validate_svg, check):
    rows, records = [], []
    for slug, variants in sorted(entry["icons"].items()):
        if not re.fullmatch(r"[a-z0-9][a-z0-9-]*", slug):
            raise ValueError(f"Invalid icon identifier in {library}: {slug}")
        theme = next(theme for theme in THEMES if theme in variants)
        record = variants[theme]
        source_file = record["file"]
        content = asset_path(source_file).read_bytes()
        digest = sha256(content)
        if digest != record["sha256"]:
            raise ValueError(f"Skill asset failed hash verification: {source_file}")
        root = validate_svg(content)
        if library == "oci" and (removed := remove_oci_underlay(root)):
            content = ET.tostring(root, encoding="utf-8", xml_declaration=True)
            validate_svg(content)
            digest = sha256(content)
            preparation = record["preparation"]
            record = dict(record, sha256=digest, preparation=dict(preparation, removed=[*preparation["removed"], removed]))
        # Keep Windows build paths short while retaining a readable filename.
        file = f"{library}-{slug[:48]}-{theme}-{digest[:12]}.svg"
        write_asset(DESTINATION / file, content, check)
        icon_id = f"{library}:{slug}"
        rows.append([icon_id, library, record["label"], record.get("category", ""),
                     record.get("aliases", []), file, record["status"]])
        records.append(dict(record, id=icon_id, library=library, name=slug, theme=theme,
                            file=file, bundled_file=source_file, bundled_sha256=variants[theme]["sha256"]))
    return rows, records


def export_catalog(skill, check):
    sys.dont_write_bytecode = True
    sys.path.insert(0, str(skill / "scripts"))
    from icons import bundled_path
    from svg_prepare import validate_svg

    source_index = (skill / "references" / "local-catalog.json").read_bytes()
    entries = json.loads(source_index)
    rows, records = [], []
    for library in LIBRARIES:
        entry = entries[library]
        for value in entry["license_files"]:
            source = bundled_path(value)
            write_asset(DESTINATION / "licenses" / source.name, source.read_bytes(), check)
        library_rows, library_records = prepare_assets(library, entry, bundled_path, validate_svg, check)
        rows.extend(library_rows)
        records.extend(library_records)

    used_ids = {row[0] for row in rows}
    for record in json.loads(ADDITIONS.read_text(encoding="utf-8")):
        icon_id = record["id"]
        library, slug = icon_id.split(":", 1)
        file = record["file"]
        if (library not in LIBRARIES or not re.fullmatch(r"[a-z0-9][a-z0-9-]*", slug)
                or icon_id in used_ids or not re.fullmatch(r"[a-z0-9-]+\.svg", file)):
            raise ValueError(f"Invalid project icon: {icon_id}")
        content = (DESTINATION / file).read_bytes()
        if sha256(content) != record["sha256"]:
            raise ValueError(f"Project icon failed hash verification: {file}")
        validate_svg(content)
        rows.append([icon_id, library, record["label"], record["category"], record["aliases"], file, record["status"]])
        records.append(dict(record, library=library, name=slug, theme="default", bundled_sha256=record["sha256"]))
        used_ids.add(icon_id)

    # One row per line gives readable diffs without inflating the runtime index.
    lines = [json.dumps(row, ensure_ascii=False, separators=(",", ":")) for row in rows]
    index = ("[\n" + ",\n".join(lines) + "\n]\n").encode("utf-8")
    manifest = {
        "version": 2,
        "source_catalog_sha256": sha256(source_index),
        "catalog_index_sha256": sha256(index),
        "icons": records,
    }
    write_catalog(INDEX, index, check)
    write_catalog(DESTINATION / "icons-manifest.json",
                  (json.dumps(manifest, ensure_ascii=False, indent=2) + "\n").encode("utf-8"), check)
    return Counter(row[1] for row in rows)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--skill", type=Path, required=True, help="Path to the installed svg-icon-assets skill")
    parser.add_argument("--check", action="store_true", help="Validate the packaged snapshot without writing files")
    args = parser.parse_args()
    counts = export_catalog(args.skill.resolve(), args.check)
    print(f"{sum(counts.values())} SVG identities: " + ", ".join(f"{name}={count}" for name, count in counts.items()))

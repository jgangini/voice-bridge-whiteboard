import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import catalog from "./boardIconCatalog.json";

test("installed OCI outlines retain artwork without the Oracle backplates", () => {
  const files = catalog.filter(row => row[1] === "oci").map(row => join("catalog", String(row[5])));
  const parser = new DOMParser();
  for (const file of [...files, "oci-ai-data-platform.svg", "oci-object-storage.svg"]) {
    const asset = join("public", "board-icons", file);
    if (!existsSync(asset)) continue;
    const svg = readFileSync(asset, "utf8");
    const paths = Array.from(parser.parseFromString(svg, "image/svg+xml").querySelectorAll("path"));
    expect(paths.length, file).toBeGreaterThan(0);
    const first = paths[0];
    const fill = first.getAttribute("fill")?.toLowerCase();
    expect(["#fcfbfa", "#fbf9f8"], file).not.toContain(fill);
    if (fill === "#ffffff" && first.getAttribute("stroke")?.toLowerCase() === fill) {
      const outline = first.getAttribute("d")!.split("z")[0] + "z";
      expect(paths.slice(1).some(path => path.getAttribute("d")?.startsWith(outline)), file).toBe(false);
    }
  }
});

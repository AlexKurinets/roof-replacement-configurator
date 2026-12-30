import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { compositeRoof, hexToRgb, pointInPolygon } from "../src/visualize/composite.js";
import { SAMPLE_HOMES, sampleHomePng } from "../src/visualize/sampleHomes.js";

async function raw(png: Buffer) {
  return sharp(png).removeAlpha().raw().toBuffer({ resolveWithObject: true });
}

describe("roof preview compositing", () => {
  for (const home of SAMPLE_HOMES) {
    it(`${home.id}: leaves every pixel outside the roof outlines unchanged`, async () => {
      const photo = await sampleHomePng(home.id);
      const out = await compositeRoof(photo, home.polygons, "#7a2e26", "metal");
      const a = await raw(photo);
      const b = await raw(out.png);
      expect(b.info.width).toBe(a.info.width);
      let changedOutside = 0;
      let changedInside = 0;
      for (let y = 0; y < a.info.height; y++) {
        for (let x = 0; x < a.info.width; x++) {
          // Stay a pixel clear of each edge, where the mask is anti-aliased.
          const at = (px: number, py: number) => home.polygons.some((p) => pointInPolygon(px, py, p.points));
          const inside = at(x + 0.5, y + 0.5);
          const near = [-1.5, 1.5].some((d) => at(x + 0.5 + d, y + 0.5) !== inside || at(x + 0.5, y + 0.5 + d) !== inside);
          if (near) continue;
          const i = (y * a.info.width + x) * 3;
          const diff = a.data[i] !== b.data[i] || a.data[i + 1] !== b.data[i + 1] || a.data[i + 2] !== b.data[i + 2];
          if (inside && diff) changedInside++;
          if (!inside && diff) changedOutside++;
        }
      }
      expect(changedOutside).toBe(0);
      expect(changedInside).toBeGreaterThan(out.roofPixels * 0.9);
    });
  }

  it("gives the roof the swatch color, shaded by the photo's own light", async () => {
    const home = SAMPLE_HOMES[0];
    const out = await compositeRoof(await sampleHomePng(home.id), home.polygons, "#4b5a6b", "shingle");
    const b = await raw(out.png);
    const sum = [0, 0, 0];
    let n = 0;
    for (let y = 0; y < b.info.height; y += 2) {
      for (let x = 0; x < b.info.width; x += 2) {
        if (!home.polygons.some((p) => pointInPolygon(x + 0.5, y + 0.5, p.points))) continue;
        const i = (y * b.info.width + x) * 3;
        for (let c = 0; c < 3; c++) sum[c] += b.data[i + c];
        n++;
      }
    }
    const mean = sum.map((s) => s / n);
    const swatch = hexToRgb("#4b5a6b");
    // The shingle texture's shadow lines darken the average a little; the hue must hold.
    for (let c = 0; c < 3; c++) expect(mean[c] / swatch[c]).toBeGreaterThan(0.8);
    for (let c = 0; c < 3; c++) expect(mean[c] / swatch[c]).toBeLessThan(1.05);
    expect(mean[2] - mean[0]).toBeGreaterThan(0.6 * (swatch[2] - swatch[0]));
  });

  it("renders the same photo and color to the same bytes", async () => {
    const home = SAMPLE_HOMES[1];
    const photo = await sampleHomePng(home.id);
    const a = await compositeRoof(photo, home.polygons, "#2f4a3a", "metal");
    const b = await compositeRoof(photo, home.polygons, "#2f4a3a", "metal");
    expect(a.png.equals(b.png)).toBe(true);
  });

  it("finds points inside polygons", () => {
    const tri: [number, number][] = [[0, 0], [10, 0], [5, 10]];
    expect(pointInPolygon(5, 3, tri)).toBe(true);
    expect(pointInPolygon(9, 9, tri)).toBe(false);
  });
});

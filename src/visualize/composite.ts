// Roof preview by masking and compositing, not by generative inpainting.
//
// The segmentation model returns roof outlines; everything outside them is copied from the photo
// unchanged. Inside, the selected product's texture is built from the manufacturer's swatch and
// multiplied by the photo's own light and shade (a blurred luminance), so the roof keeps its
// shadows while taking the exact swatch color. The same photo and color always give the same pixels.
import sharp from "sharp";
import type { RoofPolygon } from "../adapters/vendors.js";
import type { SystemCode } from "../pricing/types.js";

export function hexToRgb(hex: string): [number, number, number] {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex);
  if (!m) throw new Error(`bad color ${hex}`);
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function hash2(x: number, y: number): number {
  let h = (x * 374761393 + y * 668265263) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** Multiplicative texture factor around 1.0 for one pixel of the product. */
export function textureFactor(system: SystemCode, x: number, y: number): number {
  if (system === "metal") {
    const panel = 36;
    const px = x % panel;
    if (px < 2) return 1.18;
    if (px < 4) return 0.78;
    return 1 + (hash2(x, y) - 0.5) * 0.02;
  }
  const course = 14;
  const row = Math.floor(y / course);
  const tab = 30;
  const offset = (row % 2) * 15 + ((row * 7) % 11);
  const col = Math.floor((x + offset) / tab);
  const inRow = y % course;
  let f = 1 + (hash2(col, row) - 0.5) * 0.14; // tab-to-tab tone variation
  if (inRow < 2) f *= 0.72; // shadow line under each course
  if ((x + offset) % tab === 0) f *= 0.82; // gap between tabs
  f *= 1 + (hash2(x, y) - 0.5) * 0.08; // granules
  return f;
}

function maskSvg(width: number, height: number, polygons: RoofPolygon[]): string {
  const shapes = polygons.map((p) => `<polygon points="${p.points.map(([x, y]) => `${x},${y}`).join(" ")}" fill="#fff"/>`).join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="${width}" height="${height}" fill="#000"/>${shapes}</svg>`;
}

export interface CompositeResult {
  png: Buffer;
  width: number;
  height: number;
  roofPixels: number;
}

export async function compositeRoof(photo: Buffer, polygons: RoofPolygon[], colorHex: string, system: SystemCode): Promise<CompositeResult> {
  const src = await sharp(photo).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const { width, height } = src.info;
  const rgb = src.data;
  const mask = (await sharp(Buffer.from(maskSvg(width, height, polygons))).greyscale().raw().toBuffer()).subarray(0, width * height);
  const shade = await sharp(photo).removeAlpha().greyscale().blur(4).raw().toBuffer();

  let sum = 0;
  let count = 0;
  for (let i = 0; i < width * height; i++) {
    if (mask[i] === 255) {
      sum += shade[i];
      count++;
    }
  }
  const mean = count > 0 ? sum / count : 128;
  const [cr, cg, cb] = hexToRgb(colorHex);
  const out = Buffer.from(rgb);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      const a = mask[i];
      if (a === 0) continue;
      const light = Math.min(1.35, Math.max(0.55, shade[i] / mean));
      const f = textureFactor(system, x, y) * light;
      const w = a / 255;
      const j = i * 3;
      out[j] = Math.round(rgb[j] * (1 - w) + Math.min(255, cr * f) * w);
      out[j + 1] = Math.round(rgb[j + 1] * (1 - w) + Math.min(255, cg * f) * w);
      out[j + 2] = Math.round(rgb[j + 2] * (1 - w) + Math.min(255, cb * f) * w);
    }
  }
  const png = await sharp(out, { raw: { width, height, channels: 3 } }).png().toBuffer();
  return { png, width, height, roofPixels: count };
}

/** Pixels inside a polygon (even-odd rule), used by the segmentation stand-in for tap selection. */
export function pointInPolygon(x: number, y: number, poly: [number, number][]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i];
    const [xj, yj] = poly[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

// Synthetic sample homes for homeowners who don't upload a photo. Each is drawn from SVG, so the
// roof outlines are known exactly; the segmentation stand-in returns those outlines.
import { createHash } from "node:crypto";
import sharp from "sharp";
import type { RoofPolygon } from "../adapters/vendors.js";

export const IMAGE_W = 960;
export const IMAGE_H = 600;

export interface SampleHome {
  id: string;
  name: string;
  polygons: RoofPolygon[];
  svg: string;
}

const pts = (p: [number, number][]) => p.map(([x, y]) => `${x},${y}`).join(" ");

function scene(body: string, roofs: RoofPolygon[]): string {
  const roofPaths = roofs
    .map(
      (r) => `<polygon points="${pts(r.points)}" fill="url(#oldRoof)"/>
<polygon points="${pts(r.points)}" fill="url(#roofShade)"/>`,
    )
    .join("\n");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${IMAGE_W}" height="${IMAGE_H}" viewBox="0 0 ${IMAGE_W} ${IMAGE_H}">
<defs>
  <linearGradient id="sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#9cc3e6"/><stop offset="1" stop-color="#e3eef7"/></linearGradient>
  <linearGradient id="roofShade" x1="0" y1="0" x2="1" y2="0.4"><stop offset="0" stop-color="#ffffff" stop-opacity="0.22"/><stop offset="1" stop-color="#000000" stop-opacity="0.28"/></linearGradient>
  <pattern id="oldRoof" width="28" height="12" patternUnits="userSpaceOnUse">
    <rect width="28" height="12" fill="#7d7a73"/>
    <rect width="28" height="2" fill="#5f5c56"/>
    <rect x="13" y="2" width="1.5" height="10" fill="#686560"/>
  </pattern>
  <pattern id="siding" width="10" height="9" patternUnits="userSpaceOnUse">
    <rect width="10" height="9" fill="#e9e1d2"/><rect y="8" width="10" height="1" fill="#cfc5b3"/>
  </pattern>
</defs>
<rect width="${IMAGE_W}" height="${IMAGE_H}" fill="url(#sky)"/>
<rect y="500" width="${IMAGE_W}" height="100" fill="#6f9a52"/>
<rect y="515" width="${IMAGE_W}" height="85" fill="#628c47"/>
${body}
${roofPaths}
</svg>`;
}

const window = (x: number, y: number, w = 60, h = 70) =>
  `<rect x="${x - 4}" y="${y - 4}" width="${w + 8}" height="${h + 8}" fill="#ffffff"/><rect x="${x}" y="${y}" width="${w}" height="${h}" fill="#5b7186"/><rect x="${x + w / 2 - 1}" y="${y}" width="2" height="${h}" fill="#ffffff"/>`;
const tree = (x: number, y: number, r: number) =>
  `<rect x="${x - 6}" y="${y}" width="12" height="${520 - y}" fill="#6b4f37"/><circle cx="${x}" cy="${y - r * 0.4}" r="${r}" fill="#3f6b35"/><circle cx="${x - r * 0.5}" cy="${y}" r="${r * 0.7}" fill="#4a7a3e"/>`;

const ranchRoof: RoofPolygon = { id: "main", label: "Main roof", points: [[110, 338], [850, 338], [700, 196], [260, 196]] };
const ranch = scene(
  `${tree(60, 360, 55)}
<rect x="140" y="338" width="680" height="182" fill="url(#siding)"/>
${window(200, 380)}${window(300, 380)}${window(600, 380)}${window(700, 380)}
<rect x="440" y="390" width="70" height="130" fill="#7a3b2e"/><circle cx="500" cy="458" r="3" fill="#d8c27a"/>
<rect x="104" y="338" width="752" height="9" fill="#f4f4f2"/>
${tree(905, 380, 48)}`,
  [ranchRoof],
);

const twoStoryRoof: RoofPolygon = { id: "main", label: "Main roof", points: [[228, 236], [732, 236], [480, 86]] };
const twoStoryPorch: RoofPolygon = { id: "porch", label: "Porch roof", points: [[300, 404], [660, 404], [636, 368], [324, 368]] };
const twoStory = scene(
  `<rect x="260" y="236" width="440" height="284" fill="url(#siding)"/>
${window(300, 270)}${window(450, 270)}${window(600, 270)}
${window(320, 425, 60, 60)}${window(580, 425, 60, 60)}
<rect x="445" y="420" width="70" height="100" fill="#2f4a5e"/>
<rect x="222" y="236" width="516" height="8" fill="#f4f4f2"/>
<rect x="296" y="404" width="368" height="7" fill="#f4f4f2"/>
<rect x="318" y="411" width="8" height="109" fill="#f4f4f2"/><rect x="634" y="411" width="8" height="109" fill="#f4f4f2"/>
${tree(120, 330, 70)}`,
  [twoStoryRoof, twoStoryPorch],
);

const craftsmanRoof: RoofPolygon = { id: "main", label: "Main roof", points: [[150, 306], [810, 306], [480, 150]] };
const craftsmanGable: RoofPolygon = { id: "porch", label: "Porch gable", points: [[330, 402], [630, 402], [480, 318]] };
const craftsman = scene(
  `<rect x="180" y="306" width="600" height="214" fill="#cdb79a"/>
${window(220, 340)}${window(660, 340)}
<rect x="360" y="402" width="240" height="118" fill="#b9a284"/>
<rect x="445" y="425" width="70" height="95" fill="#5a3a28"/>
<rect x="144" y="306" width="672" height="8" fill="#f4f4f2"/>
<rect x="326" y="402" width="308" height="7" fill="#f4f4f2"/>
<rect x="352" y="409" width="14" height="111" fill="#f4f4f2"/><rect x="594" y="409" width="14" height="111" fill="#f4f4f2"/>
${tree(880, 340, 60)}`,
  [craftsmanRoof, craftsmanGable],
);

export const SAMPLE_HOMES: SampleHome[] = [
  { id: "ranch_hip", name: "Single-story ranch, hip roof", polygons: [ranchRoof], svg: ranch },
  { id: "two_story_gable", name: "Two-story, gable roof and porch", polygons: [twoStoryRoof, twoStoryPorch], svg: twoStory },
  { id: "craftsman_porch", name: "Craftsman with porch gable", polygons: [craftsmanRoof, craftsmanGable], svg: craftsman },
];

const cache = new Map<string, Buffer>();

export async function sampleHomePng(id: string): Promise<Buffer> {
  const home = SAMPLE_HOMES.find((h) => h.id === id);
  if (!home) throw new Error(`unknown sample home ${id}`);
  let png = cache.get(id);
  if (!png) {
    png = await sharp(Buffer.from(home.svg)).png({ compressionLevel: 9 }).toBuffer();
    cache.set(id, png);
  }
  return png;
}

/** Fingerprint of the decoded pixels, so a re-encoded copy of the same image still matches. */
export async function pixelFingerprint(image: Buffer): Promise<string> {
  const { data, info } = await sharp(image).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  return createHash("sha256").update(`${info.width}x${info.height}:`).update(data).digest("hex");
}

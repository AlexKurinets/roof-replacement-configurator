// Roof previews: a sample home or the homeowner's photo, the segmentation model's roof outlines,
// and the selected product's swatch composited inside them.
import { createHash } from "node:crypto";
import sharp from "sharp";
import { z } from "zod";
import { VendorError } from "../adapters/vendors.js";
import { compositeRoof } from "../visualize/composite.js";
import { SAMPLE_HOMES, sampleHomePng } from "../visualize/sampleHomes.js";
import { HttpError } from "./errors.js";
import type { Ctx } from "./homeowner.js";
import { getPublished } from "./priceBooks.js";

export const MAX_UPLOAD_BYTES = 8 * 1024 * 1024;
export const MAX_WIDTH = 1280;

const input = z
  .object({
    leadId: z.uuid().optional(),
    sampleHomeId: z.string().optional(),
    photo: z.string().optional(), // data URL from the browser, already resized there
    productCode: z.string(),
    colorCode: z.string(),
    points: z.array(z.object({ x: z.number(), y: z.number() })).max(10).default([]),
  })
  .refine((v) => Boolean(v.sampleHomeId) !== Boolean(v.photo), "send either a sample home or a photo");

export function listSampleHomes() {
  return SAMPLE_HOMES.map((h) => ({ id: h.id, name: h.name, url: `/api/sample-homes/${h.id}.png` }));
}

async function decodePhoto(dataUrl: string): Promise<Buffer> {
  const m = /^data:image\/(png|jpeg|webp);base64,(.+)$/.exec(dataUrl);
  if (!m) throw new HttpError(422, "bad_photo", "Upload a PNG, JPEG or WebP photo");
  const raw = Buffer.from(m[2], "base64");
  if (raw.length > MAX_UPLOAD_BYTES) throw new HttpError(413, "photo_too_large", "That photo is over 8 MB");
  try {
    const meta = await sharp(raw).metadata();
    if (!meta.width || !meta.height) throw new Error("no size");
    // Normalise orientation and size so the outlines and the composite share one coordinate space.
    return await sharp(raw).rotate().resize({ width: MAX_WIDTH, withoutEnlargement: true }).png().toBuffer();
  } catch {
    throw new HttpError(422, "bad_photo", "That file couldn't be read as an image");
  }
}

export async function visualize(ctx: Ctx, raw: unknown) {
  const req = input.parse(raw);
  const { doc } = await getPublished(ctx.db);
  const product = doc.products.find((p) => p.code === req.productCode && p.active);
  const color = product?.colors.find((c) => c.code === req.colorCode);
  if (!product || !color) throw new HttpError(422, "color_unavailable", "Pick a product and color from the price book");

  const photo = req.sampleHomeId ? await sampleHomePng(req.sampleHomeId).catch(() => {
    throw new HttpError(404, "sample_home_not_found", "No such sample home");
  }) : await decodePhoto(req.photo!);

  let polygons;
  try {
    ({ polygons } = await ctx.vendors.segmentation.segment({ imageBase64: photo.toString("base64"), points: req.points }));
  } catch (err) {
    if (err instanceof VendorError && err.status === 422) {
      throw new HttpError(422, "no_roof_found", "We couldn't find the roof in that photo. Try another angle or a sample home.");
    }
    throw err;
  }
  if (!polygons.length) throw new HttpError(422, "no_roof_found", "No roof section at that point");
  const out = await compositeRoof(photo, polygons, color.hex, product.system);
  await ctx.db.query(
    "insert into renders (lead_id, sample_home, photo_sha256, color_hex, polygons) values ($1, $2, $3, $4, $5)",
    [req.leadId ?? null, req.sampleHomeId ?? null, createHash("sha256").update(photo).digest("hex"), color.hex, JSON.stringify(polygons)],
  );
  return {
    image: `data:image/png;base64,${out.png.toString("base64")}`,
    width: out.width,
    height: out.height,
    polygons,
    color: { name: color.name, hex: color.hex },
  };
}

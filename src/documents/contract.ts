// Contract and change-order PDFs, generated from a stored quote so the document, the signature
// request and the deposit all describe the same numbers. The company and wording are placeholders.
import { PDFDocument, type PDFFont, type PDFPage, rgb, StandardFonts } from "pdf-lib";
import type { Quote } from "../pricing/types.js";

export const COMPANY = "Calloway Springs Roofing Co. (synthetic)";

export function dollars(cents: number): string {
  return `$${(cents / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

interface Party {
  name: string;
  email: string;
  address: string;
}

class Writer {
  y = 750;
  page: PDFPage;
  constructor(
    private doc: PDFDocument,
    private font: PDFFont,
    private bold: PDFFont,
  ) {
    this.page = doc.addPage([612, 792]);
  }
  ensure(h: number) {
    if (this.y - h < 60) {
      this.page = this.doc.addPage([612, 792]);
      this.y = 750;
    }
  }
  text(s: string, opts: { size?: number; bold?: boolean; x?: number; color?: [number, number, number] } = {}) {
    const size = opts.size ?? 10;
    const font = opts.bold ? this.bold : this.font;
    for (const line of this.wrap(s, font, size, 612 - 72 - (opts.x ?? 54))) {
      this.ensure(size + 4);
      this.page.drawText(line, { x: opts.x ?? 54, y: this.y, size, font, color: rgb(...(opts.color ?? [0.1, 0.1, 0.1])) });
      this.y -= size + 4;
    }
  }
  row(left: string, right: string, bold = false) {
    this.ensure(14);
    const font = bold ? this.bold : this.font;
    this.page.drawText(left, { x: 54, y: this.y, size: 10, font });
    const w = font.widthOfTextAtSize(right, 10);
    this.page.drawText(right, { x: 558 - w, y: this.y, size: 10, font });
    this.y -= 14;
  }
  gap(h = 8) {
    this.y -= h;
  }
  private wrap(s: string, font: PDFFont, size: number, width: number): string[] {
    const words = s.split(/\s+/);
    const lines: string[] = [];
    let cur = "";
    for (const w of words) {
      const t = cur ? `${cur} ${w}` : w;
      if (font.widthOfTextAtSize(t, size) > width && cur) {
        lines.push(cur);
        cur = w;
      } else cur = t;
    }
    if (cur) lines.push(cur);
    return lines;
  }
}

async function start(title: string, subject: string) {
  const doc = await PDFDocument.create();
  doc.setTitle(title);
  doc.setAuthor(COMPANY);
  doc.setSubject(subject);
  // Fixed dates keep the bytes stable for a given input.
  doc.setCreationDate(new Date(0));
  doc.setModificationDate(new Date(0));
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  return { doc, w: new Writer(doc, font, bold) };
}

export async function renderContract(input: {
  contractId: string;
  customer: Party;
  quote: Quote;
  toleranceBps: number;
}): Promise<Uint8Array> {
  const { quote } = input;
  const { doc, w } = await start("Roof replacement agreement", `contract ${input.contractId} quote ${quote.hash}`);
  w.text(COMPANY, { size: 9, color: [0.35, 0.35, 0.35] });
  w.text("Roof Replacement Agreement", { size: 18, bold: true });
  w.gap();
  w.text(`Customer: ${input.customer.name} (${input.customer.email})`);
  w.text(`Property: ${input.customer.address}`);
  w.text(`Agreement ${input.contractId}. Priced on price book version ${quote.priceBookVersion}, quote ${quote.hash.slice(0, 16)}.`);
  w.gap();
  w.text("Scope and price", { size: 12, bold: true });
  for (const line of quote.lines) {
    w.row(`${line.description} (${line.qty} ${line.unit})`, dollars(line.priceCents));
  }
  w.gap(4);
  w.row("Contract price", dollars(quote.totalCents), true);
  w.row("Deposit due on signing", dollars(quote.depositCents), true);
  w.row("Balance due on completion", dollars(quote.totalCents - quote.depositCents));
  w.gap();
  w.text("Terms", { size: 12, bold: true });
  w.text(
    `Measurement. This price is based on an aerial roof measurement. After the deposit we order a full measurement report. ` +
      `If that report changes the price by ${input.toleranceBps / 100}% or less, this price stands. If it changes the price by more, ` +
      `we will send a change order for your signature before any materials are ordered, and you may cancel with a full refund of the deposit instead.`,
  );
  w.text(
    `Decking. ${quote.decking.includedSheets} sheet(s) of decking replacement are included. Additional rotten or damaged sheets found ` +
      `during tear-off are replaced at ${dollars(quote.decking.perSheetCents)} per sheet, with photos sent to you.`,
  );
  if (quote.adjustments.length) w.text(`Warranty requirements. ${quote.adjustments.join(". ")}.`);
  w.gap(16);
  w.text("Customer signature: /sig1/", { size: 11 });
  w.text("Date: /date1/", { size: 11 });
  return doc.save({ useObjectStreams: false });
}

export async function renderChangeOrder(input: {
  changeOrderId: string;
  contractId: string;
  customer: Party;
  previousTotalCents: number;
  quote: Quote;
}): Promise<Uint8Array> {
  const { quote } = input;
  const { doc, w } = await start("Change order", `change order ${input.changeOrderId} contract ${input.contractId} quote ${quote.hash}`);
  w.text(COMPANY, { size: 9, color: [0.35, 0.35, 0.35] });
  w.text("Change Order: Verified Measurement", { size: 18, bold: true });
  w.gap();
  w.text(`Customer: ${input.customer.name}. Property: ${input.customer.address}. Agreement ${input.contractId}.`);
  w.text(
    `The full measurement report measured ${quote.roof.squares} squares. Repriced with the same products and the same price book ` +
      `(version ${quote.priceBookVersion}), the contract price changes as follows.`,
  );
  w.gap();
  w.row("Signed contract price", dollars(input.previousTotalCents));
  w.row("Price from the verified measurement", dollars(quote.totalCents), true);
  w.row("Difference", dollars(quote.totalCents - input.previousTotalCents));
  w.gap();
  w.text("Signing accepts the new price. Declining cancels the agreement and refunds the deposit in full.");
  w.gap(16);
  w.text("Customer signature: /sig1/", { size: 11 });
  return doc.save({ useObjectStreams: false });
}

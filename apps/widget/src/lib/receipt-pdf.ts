export interface ReceiptData {
  merchant?: { name?: string };
  orderId: string;
  transactionId?: string | null;
  amount: number;
  shippingFee?: number;
  paymentType?: string;
  paidAt?: string | null;
  items?: Array<{
    name?: string;
    quantity?: number;
    price?: number;
    subtotal?: number;
  }>;
  buyer?: {
    name?: string;
    email?: string;
    phone?: string;
    addressLine?: string;
    subdistrict?: string;
    district?: string;
    city?: string;
    province?: string;
    postalCode?: string;
    deliveryNote?: string;
  };
}

type PdfPage = string[];

const colors = {
  rose: "0.914 0.263 0.384",
  roseLight: "1 0.949 0.957",
  navy: "0.122 0.157 0.212",
  text: "0.173 0.2 0.247",
  muted: "0.38 0.42 0.48",
  line: "0.88 0.89 0.91",
  panel: "0.965 0.969 0.976",
  green: "0.09 0.42 0.27",
  greenLight: "0.91 0.965 0.93",
  white: "1 1 1",
};

const money = (value: number) =>
  `Rp ${new Intl.NumberFormat("id-ID", { maximumFractionDigits: 0 }).format(value)}`;

function ascii(value: unknown): string {
  return String(value ?? "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^\x20-\x7e]/g, "?");
}

function escapePdf(value: string): string {
  return value
    .replace(/\\/g, "\\\\")
    .replace(/\(/g, "\\(")
    .replace(/\)/g, "\\)");
}

function wrap(value: string, width: number): string[] {
  const words = ascii(value).split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let line = "";
  for (const word of words) {
    if (word.length > width) {
      if (line) lines.push(line);
      line = "";
      for (let offset = 0; offset < word.length; offset += width) {
        const segment = word.slice(offset, offset + width);
        if (segment.length === width) lines.push(segment);
        else line = segment;
      }
      continue;
    }
    const next = line ? `${line} ${word}` : word;
    if (next.length > width) {
      lines.push(line);
      line = word;
    } else {
      line = next;
    }
  }
  if (line) lines.push(line);
  return lines;
}

function text(
  page: PdfPage,
  x: number,
  y: number,
  value: string,
  size = 10,
  bold = false,
  color = colors.text,
) {
  page.push(
    `${color} rg BT /${bold ? "F2" : "F1"} ${size} Tf ${x} ${y} Td (${escapePdf(ascii(value))}) Tj ET`,
  );
}

function rightText(
  page: PdfPage,
  right: number,
  y: number,
  value: string,
  size = 10,
  bold = false,
  color = colors.text,
) {
  const safeValue = ascii(value);
  const estimatedWidth = safeValue.length * size * (bold ? 0.56 : 0.52);
  text(page, right - estimatedWidth, y, safeValue, size, bold, color);
}

function rect(page: PdfPage, x: number, y: number, width: number, height: number, color: string) {
  page.push(`${color} rg ${x} ${y} ${width} ${height} re f`);
}

function line(page: PdfPage, x1: number, y1: number, x2: number, y2: number, color = colors.line) {
  page.push(`${color} RG 0.7 w ${x1} ${y1} m ${x2} ${y2} l S`);
}

function paidDate(value?: string | null): string {
  if (!value) return "-";
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return ascii(value);
  return `${new Intl.DateTimeFormat("id-ID", {
    dateStyle: "long",
    timeStyle: "short",
    timeZone: "Asia/Jakarta",
  }).format(date)} WIB`;
}

function drawHeader(page: PdfPage, receipt: ReceiptData, continuation = false): number {
  const merchantName = receipt.merchant?.name?.trim() || "Merchant";
  rect(page, 0, 834, 595, 8, colors.rose);
  const merchantLines = wrap(merchantName, 40).slice(0, 2);
  text(page, 48, 817, "PENJUAL", 8, true, colors.muted);
  text(page, 48, 798, merchantLines[0] || "Merchant", 18, true, colors.navy);
  if (merchantLines[1]) text(page, 48, 777, merchantLines[1], 18, true, colors.navy);
  text(
    page,
    48,
    752,
    continuation ? "RINCIAN PESANAN (LANJUTAN)" : "NOTA PEMBAYARAN",
    9,
    true,
    colors.muted,
  );
  if (!continuation) {
    rect(page, 470, 782, 77, 27, colors.greenLight);
    text(page, 487, 791, "LUNAS", 10, true, colors.green);
  }
  line(page, 48, 735, 547, 735);
  return 718;
}

function addTableHeader(page: PdfPage, y: number) {
  rect(page, 48, y - 7, 499, 25, colors.panel);
  text(page, 60, y + 1, "Produk", 9, true, colors.muted);
  rightText(page, 457, y + 1, "Qty", 9, true, colors.muted);
  rightText(page, 535, y + 1, "Jumlah", 9, true, colors.muted);
  return y - 24;
}

function createPageContent(receipt: ReceiptData): PdfPage[] {
  const buyer = receipt.buyer || {};
  let address = [
    buyer.addressLine,
    buyer.subdistrict,
    buyer.district,
    buyer.city,
    buyer.province,
    buyer.postalCode,
  ]
    .filter(Boolean)
    .join(", ");
  if (buyer.deliveryNote) address += `${address ? " " : ""}(Catatan: ${buyer.deliveryNote})`;
  const pages: PdfPage[] = [[]];
  let page = pages[0];
  let y = drawHeader(page, receipt);

  text(page, 48, y, "NOMOR PESANAN", 8, true, colors.muted);
  text(page, 48, y - 16, receipt.orderId, 10, true, colors.text);
  text(page, 315, y, "ID TRANSAKSI", 8, true, colors.muted);
  text(page, 315, y - 16, receipt.transactionId || "-", 10, true, colors.text);
  text(page, 48, y - 39, "WAKTU PEMBAYARAN", 8, true, colors.muted);
  text(page, 48, y - 55, paidDate(receipt.paidAt), 10, false, colors.text);
  text(page, 315, y - 39, "METODE PEMBAYARAN", 8, true, colors.muted);
  text(page, 315, y - 55, ascii(receipt.paymentType || "QRIS").toUpperCase(), 10, true, colors.text);

  rect(page, 48, 498, 499, 125, colors.panel);
  text(page, 63, 603, "INFORMASI PEMBELI", 9, true, colors.muted);
  text(page, 63, 581, buyer.name || "-", 11, true, colors.text);
  text(page, 63, 563, buyer.email || "-", 9, false, colors.text);
  text(page, 315, 581, buyer.phone || "-", 9, false, colors.text);
  text(page, 63, 541, "ALAMAT PENGIRIMAN", 8, true, colors.muted);
  const addressLines = wrap(address || "-", 84).slice(0, 2);
  addressLines.forEach((addressLine, index) =>
    text(page, 63, 526 - index * 12, addressLine, 9, false, colors.text),
  );

  text(page, 48, 478, "RINCIAN BARANG", 11, true, colors.navy);
  y = addTableHeader(page, 455);

  const items = receipt.items || [];
  if (items.length === 0) {
    text(page, 60, y - 4, "Tidak ada rincian barang.", 9, false, colors.muted);
    y -= 27;
  }
  for (const item of items) {
    const nameLines = wrap(item.name || "Produk", 53);
    const rowHeight = Math.max(28, nameLines.length * 13 + 8);
    if (y - rowHeight < 160) {
      page = [];
      pages.push(page);
      y = drawHeader(page, receipt, true);
      y = addTableHeader(page, y);
    }
    nameLines.forEach((nameLine, index) =>
      text(page, 60, y - 7 - index * 13, nameLine, 9, index === 0, colors.text),
    );
    rightText(page, 457, y - 7, String(item.quantity || 0), 9, false, colors.text);
    rightText(page, 535, y - 7, money(item.subtotal || 0), 9, false, colors.text);
    y -= rowHeight;
    line(page, 60, y + 1, 535, y + 1);
  }

  if (y < 185) {
    page = [];
    pages.push(page);
    y = drawHeader(page, receipt, true);
  }
  const shipping = receipt.shippingFee || 0;
  const subtotal = Math.max(0, receipt.amount - shipping);
  const totalsTop = y - 18;
  text(page, 340, totalsTop, "Subtotal barang", 9, false, colors.muted);
  rightText(page, 535, totalsTop, money(subtotal), 9, false, colors.text);
  text(page, 340, totalsTop - 20, "Ongkos kirim", 9, false, colors.muted);
  rightText(page, 535, totalsTop - 20, money(shipping), 9, false, colors.text);
  rect(page, 325, totalsTop - 65, 222, 31, colors.roseLight);
  text(page, 338, totalsTop - 54, "TOTAL DIBAYAR", 9, true, colors.rose);
  rightText(page, 534, totalsTop - 54, money(receipt.amount), 11, true, colors.rose);

  return pages;
}

export function createReceiptPdf(receipt: ReceiptData): Blob {
  const pages = createPageContent(receipt);
  pages.forEach((page, index) => {
    line(page, 48, 64, 547, 64);
    text(page, 48, 47, "Kiva membantu menyediakan layanan pemesanan dan pembayaran.", 7, false, colors.muted);
    rightText(page, 547, 47, `${index + 1} / ${pages.length}`, 7, false, colors.muted);
  });

  const objects: string[] = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Kids [${pages.map((_, index) => `${5 + index * 2} 0 R`).join(" ")}] /Count ${pages.length} >>`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>",
  ];
  pages.forEach((commands, index) => {
    const pageObject = 5 + index * 2;
    const streamObject = pageObject + 1;
    const stream = commands.join("\n");
    const streamLength = new TextEncoder().encode(stream).length;
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${streamObject} 0 R >>`,
    );
    objects.push(`<< /Length ${streamLength} >>\nstream\n${stream}\nendstream`);
  });

  let document = "%PDF-1.4\n";
  const offsets = [0];
  objects.forEach((object, index) => {
    offsets.push(new TextEncoder().encode(document).length);
    document += `${index + 1} 0 obj\n${object}\nendobj\n`;
  });
  const xrefOffset = new TextEncoder().encode(document).length;
  document += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  offsets.slice(1).forEach((offset) => {
    document += `${String(offset).padStart(10, "0")} 00000 n \n`;
  });
  document += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF`;
  return new Blob([document], { type: "application/pdf" });
}

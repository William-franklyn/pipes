// Turn plain content into real files. Pure JavaScript, so it runs on Vercel.
import ExcelJS from "exceljs";
import { Document, HeadingLevel, Packer, Paragraph, TextRun } from "docx";
import { PDFDocument, StandardFonts, rgb } from "pdf-lib";

export const FORMATS = ["xlsx", "csv", "docx", "pdf", "markdown", "text", "code", "svg", "html"] as const;
export type Format = (typeof FORMATS)[number];

export type Sheet = { name: string; rows: (string | number | boolean | null)[][] };

export type Built = { bytes: Buffer; mime: string; ext: string; preview: string };

const MIME: Record<string, string> = {
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  pdf: "application/pdf",
  csv: "text/csv; charset=utf-8",
  markdown: "text/markdown; charset=utf-8",
  text: "text/plain; charset=utf-8",
  code: "text/plain; charset=utf-8",
  svg: "image/svg+xml",
  html: "text/html; charset=utf-8",
};

const clip = (s: string, n = 4000) => (s.length > n ? s.slice(0, n) + "\n..." : s);

function tablePreview(sheets: Sheet[]) {
  return clip(sheets.map((s) => `[${s.name}]\n` + s.rows.slice(0, 15).map((r) => r.map((c) => c ?? "").join(" | ")).join("\n")).join("\n\n"));
}

function csvCell(v: unknown) {
  const s = v === null || v === undefined ? "" : String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

// ---- Markdown, kept simple on purpose: headings, bullets, numbered items, code blocks, paragraphs.
type Block = { kind: "h1" | "h2" | "h3" | "bullet" | "number" | "code" | "p"; text: string };
function parseMarkdown(md: string): Block[] {
  const out: Block[] = [];
  const lines = md.replace(/\r/g, "").split("\n");
  let para: string[] = [];
  const flush = () => { if (para.length) { out.push({ kind: "p", text: para.join(" ") }); para = []; } };
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (l.startsWith("```")) {
      flush();
      const code: string[] = [];
      while (++i < lines.length && !lines[i].startsWith("```")) code.push(lines[i]);
      out.push({ kind: "code", text: code.join("\n") });
      continue;
    }
    const h = l.match(/^(#{1,3})\s+(.*)/);
    if (h) { flush(); out.push({ kind: (`h${h[1].length}`) as Block["kind"], text: h[2] }); continue; }
    const b = l.match(/^\s*[-*]\s+(.*)/);
    if (b) { flush(); out.push({ kind: "bullet", text: b[1] }); continue; }
    const n = l.match(/^\s*(\d+)[.)]\s+(.*)/);
    if (n) { flush(); out.push({ kind: "number", text: `${n[1]}. ${n[2]}` }); continue; }
    if (!l.trim()) { flush(); continue; }
    para.push(l.trim());
  }
  flush();
  return out;
}
const plain = (s: string) => s.replace(/\*\*(.+?)\*\*/g, "$1").replace(/\*(.+?)\*/g, "$1").replace(/`(.+?)`/g, "$1").replace(/\[(.+?)\]\((.+?)\)/g, "$1 ($2)");

async function buildDocx(md: string, title?: string): Promise<Buffer> {
  const children: Paragraph[] = [];
  if (title) children.push(new Paragraph({ text: title, heading: HeadingLevel.TITLE }));
  for (const b of parseMarkdown(md)) {
    if (b.kind === "h1") children.push(new Paragraph({ text: plain(b.text), heading: HeadingLevel.HEADING_1 }));
    else if (b.kind === "h2") children.push(new Paragraph({ text: plain(b.text), heading: HeadingLevel.HEADING_2 }));
    else if (b.kind === "h3") children.push(new Paragraph({ text: plain(b.text), heading: HeadingLevel.HEADING_3 }));
    else if (b.kind === "bullet") children.push(new Paragraph({ text: plain(b.text), bullet: { level: 0 } }));
    else if (b.kind === "code") for (const line of b.text.split("\n"))
      children.push(new Paragraph({ children: [new TextRun({ text: line || " ", font: "Consolas", size: 19 })] }));
    else children.push(new Paragraph({ text: plain(b.text) }));
  }
  const doc = new Document({ sections: [{ children }] });
  return Buffer.from(await Packer.toBuffer(doc));
}

async function buildPdf(md: string, title?: string): Promise<Buffer> {
  const pdf = await PDFDocument.create();
  const regular = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const mono = await pdf.embedFont(StandardFonts.Courier);
  // The built-in PDF fonts only cover Western characters; swap anything else for "?".
  const safe = (s: string) => s.replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[–—]/g, "-").replace(/•/g, "·").replace(/[^\x09\x0A\x0D\x20-\x7E\xA0-\xFF]/g, "?");
  const W = 612, H = 792, M = 56, maxW = W - 2 * M;
  let page = pdf.addPage([W, H]);
  let y = H - M;
  const newPage = () => { page = pdf.addPage([W, H]); y = H - M; };
  const write = (text: string, font = regular, size = 11, indent = 0, gap = 6) => {
    const words = safe(text).split(/(\s+)/);
    let line = "";
    const lines: string[] = [];
    for (const w of words) {
      const t = line + w;
      if (font.widthOfTextAtSize(t, size) > maxW - indent && line.trim()) { lines.push(line.trimEnd()); line = w.trimStart(); }
      else line = t;
    }
    if (line.trim() || !lines.length) lines.push(line.trimEnd());
    for (const l of lines) {
      if (y < M + size) newPage();
      page.drawText(l, { x: M + indent, y: y - size, size, font, color: rgb(0.1, 0.13, 0.2) });
      y -= size * 1.4;
    }
    y -= gap;
  };
  if (title) write(title, bold, 22, 0, 12);
  for (const b of parseMarkdown(md)) {
    if (b.kind === "h1") write(plain(b.text), bold, 18, 0, 8);
    else if (b.kind === "h2") write(plain(b.text), bold, 15, 0, 6);
    else if (b.kind === "h3") write(plain(b.text), bold, 12.5, 0, 4);
    else if (b.kind === "bullet") write("·  " + plain(b.text), regular, 11, 10, 3);
    else if (b.kind === "number") write(plain(b.text), regular, 11, 10, 3);
    else if (b.kind === "code") { for (const l of b.text.split("\n")) write(l || " ", mono, 9.5, 10, 0); y -= 6; }
    else write(plain(b.text));
  }
  return Buffer.from(await pdf.save());
}

async function buildXlsx(sheets: Sheet[]): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = "Pipes";
  for (const s of sheets) {
    const ws = wb.addWorksheet(s.name.slice(0, 31) || "Sheet1");
    for (const r of s.rows) ws.addRow(r.map((c) => (typeof c === "string" && c.startsWith("=") ? { formula: c.slice(1) } : c)));
    if (s.rows.length) {
      ws.getRow(1).font = { bold: true };
      ws.views = [{ state: "frozen", ySplit: 1 }];
      ws.columns.forEach((col) => {
        let w = 10;
        col.eachCell?.({ includeEmpty: false }, (cell) => { w = Math.max(w, Math.min(60, String(cell.value ?? "").length + 2)); });
        col.width = w;
      });
    }
  }
  return Buffer.from(await wb.xlsx.writeBuffer());
}

export async function build(format: Format, input: { content?: string; sheets?: Sheet[]; title?: string }): Promise<Built> {
  const content = input.content ?? "";
  switch (format) {
    case "xlsx": {
      const sheets = input.sheets?.length ? input.sheets : [{ name: "Sheet1", rows: [] }];
      return { bytes: await buildXlsx(sheets), mime: MIME.xlsx, ext: "xlsx", preview: tablePreview(sheets) };
    }
    case "csv": {
      const rows = input.sheets?.[0]?.rows;
      const text = rows ? rows.map((r) => r.map(csvCell).join(",")).join("\n") : content;
      return { bytes: Buffer.from(text, "utf8"), mime: MIME.csv, ext: "csv", preview: clip(text) };
    }
    case "docx":
      return { bytes: await buildDocx(content, input.title), mime: MIME.docx, ext: "docx", preview: clip(content) };
    case "pdf":
      return { bytes: await buildPdf(content, input.title), mime: MIME.pdf, ext: "pdf", preview: clip(content) };
    case "markdown":
      return { bytes: Buffer.from(content, "utf8"), mime: MIME.markdown, ext: "md", preview: clip(content) };
    case "svg":
      if (!/^\s*(<\?xml[^>]*>\s*)?<svg[\s>]/i.test(content)) throw new Error("svg content must start with <svg");
      return { bytes: Buffer.from(content, "utf8"), mime: MIME.svg, ext: "svg", preview: "" };
    case "html":
      return { bytes: Buffer.from(content, "utf8"), mime: MIME.html, ext: "html", preview: clip(content) };
    case "code":
    case "text":
    default:
      return { bytes: Buffer.from(content, "utf8"), mime: MIME.text, ext: "txt", preview: clip(content) };
  }
}

// What we can tell about an uploaded file from its name and first bytes.
export function sniff(name: string, bytes: Buffer): { mime: string; format: string } {
  const ext = name.toLowerCase().split(".").pop() ?? "";
  const head = bytes.subarray(0, 8);
  if (head[0] === 0x89 && head[1] === 0x50) return { mime: "image/png", format: "png" };
  if (head[0] === 0xff && head[1] === 0xd8) return { mime: "image/jpeg", format: "jpg" };
  if (head.subarray(0, 4).toString() === "GIF8") return { mime: "image/gif", format: "gif" };
  if (head.subarray(0, 4).toString("latin1") === "RIFF" && bytes.subarray(8, 12).toString("latin1") === "WEBP") return { mime: "image/webp", format: "webp" };
  if (head.subarray(0, 4).toString() === "%PDF") return { mime: MIME.pdf, format: "pdf" };
  if (head[0] === 0x50 && head[1] === 0x4b) {
    if (ext === "xlsx") return { mime: MIME.xlsx, format: "xlsx" };
    if (ext === "docx") return { mime: MIME.docx, format: "docx" };
    return { mime: "application/zip", format: "other" };
  }
  const textExt: Record<string, string> = { md: "markdown", csv: "csv", svg: "svg", html: "html", htm: "html", txt: "text" };
  if (textExt[ext]) return { mime: MIME[textExt[ext]] ?? "text/plain; charset=utf-8", format: textExt[ext] };
  const codeExt = ["ts", "tsx", "js", "jsx", "py", "c", "cpp", "h", "cu", "java", "go", "rs", "json", "yaml", "yml", "sql", "sh", "css", "rb", "swift", "kt"];
  if (codeExt.includes(ext)) return { mime: "text/plain; charset=utf-8", format: "code" };
  return { mime: "application/octet-stream", format: "other" };
}

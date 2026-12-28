// Plain text from a connector file. Uploads already use pdf-parse and mammoth
// (src/uploads/service.js). Connector reads use the same parsers, with a size
// cap, and they never throw the upload page's wording.
import mammoth from "mammoth";
import { PDFParse } from "pdf-parse";

export const FILE_BYTE_CAP = 20 * 1024 * 1024;
export const FILE_TEXT_CAP = 12_000;

const BASE64_BLOB = /(?:data:[^;]+;base64,)?[A-Za-z0-9+/]{200,}={0,2}/g;

function looksLikeBase64(match) {
  const body = match.replace(/^data:[^;]+;base64,/, "").replace(/=+$/, "");
  if (body.length < 200) return false;
  if (/^(.)\1+$/.test(body)) return false;
  return /[A-Z]/.test(body) && /[a-z]/.test(body) && /[0-9+/]/.test(body);
}

/** HTML, scripts, and long base64 blobs become plain text. Short strings stay intact. */
export function cleanConnectorText(value, cap = FILE_TEXT_CAP) {
  const text = typeof value === "string" ? value : JSON.stringify(value ?? "", null, 2);
  const cleaned = text
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(BASE64_BLOB, (match) => (looksLikeBase64(match) ? "[binary omitted]" : match))
    .replace(/\u0000/g, "")
    .trim();
  if (!cleaned) return "";
  if (cleaned.length <= cap) return cleaned;
  const note = "\n[Truncated to fit the reply.]";
  return `${cleaned.slice(0, Math.max(0, cap - note.length))}${note}`;
}

export function parserForName(mimeType = "", fileName = "") {
  const mime = String(mimeType || "").toLowerCase();
  const name = String(fileName || "").toLowerCase();
  if (mime === "application/pdf" || name.endsWith(".pdf")) return "pdf";
  if (mime === "application/vnd.openxmlformats-officedocument.wordprocessingml.document" || name.endsWith(".docx")) return "docx";
  return "text";
}

export async function extractBufferText(buffer, parser = "text") {
  const bytes = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer ?? []);
  if (bytes.length > FILE_BYTE_CAP) {
    const error = new Error("That file is larger than 20 MB, so it was not read.");
    error.code = "file_too_large";
    throw error;
  }
  if (!bytes.length) return "";
  if (parser === "pdf") {
    const pdf = new PDFParse({ data: bytes });
    try {
      return cleanConnectorText((await pdf.getText())?.text || "");
    } finally {
      await pdf.destroy?.();
    }
  }
  if (parser === "docx") {
    const result = await mammoth.extractRawText({ buffer: bytes });
    return cleanConnectorText(result?.value || "");
  }
  return cleanConnectorText(bytes.toString("utf8"));
}

function decodeBase64(value) {
  const raw = String(value || "").replace(/^data:[^;]+;base64,/, "").replace(/\s/g, "");
  if (!raw || !/^[A-Za-z0-9+/=]+$/.test(raw)) return null;
  return Buffer.from(raw, "base64");
}

/**
 * A connector payload may be plain text, base64 bytes, or a small object with either.
 * Binary fields are extracted with the parser the file type asks for.
 */
export async function textFromFilePayload(payload, { parser = "text", fileName = "" } = {}) {
  const data = payload && typeof payload === "object" && !Buffer.isBuffer(payload) ? payload : { text: payload };
  const nested = data.data && typeof data.data === "object" ? data.data : null;
  const source = nested || data;
  const mime = source.mimeType || source.mime_type || data.mimeType || "";
  const name = source.fileName || source.name || source.file_name || fileName;
  const chosen = parser === "text" ? parserForName(mime, name) : parser;
  const direct = source.text ?? source.content ?? source.body ?? (typeof payload === "string" ? payload : null);
  const encoded = source.base64 || source.bytes_base64 || source.file_content_base64 || null;
  if (chosen !== "text" && encoded) return extractBufferText(decodeBase64(encoded) || Buffer.alloc(0), chosen);
  if (typeof direct === "string" && direct.trim() && chosen === "text") return cleanConnectorText(direct);
  if (encoded && chosen === "text") return extractBufferText(decodeBase64(encoded) || Buffer.alloc(0), "text");
  if (typeof direct === "string" && direct.trim() && chosen !== "text") return extractBufferText(Buffer.from(direct), chosen);
  return "";
}

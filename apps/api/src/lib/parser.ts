/**
 * Document parser — extracts plain text from uploaded files.
 *
 * Supported formats:
 * - PDF (via pdf-parse)
 * - TXT / CSV (direct UTF-8 decode)
 */

/**
 * Parse a document buffer and extract plain text.
 */
export async function parseDocument(
  buffer: Buffer | ArrayBuffer,
  mimeType: string
): Promise<string> {
  const buf = buffer instanceof ArrayBuffer ? Buffer.from(buffer) : buffer;

  switch (mimeType) {
    case 'application/pdf':
      return parsePDF(buf);
    case 'text/plain':
    case 'text/csv':
    case 'text/markdown':
      return parseText(buf);
    default:
      throw new Error(`Unsupported file type: ${mimeType}`);
  }
}

/**
 * Parse PDF using pdf-parse.
 */
async function parsePDF(buffer: Buffer): Promise<string> {
  // Dynamic import to avoid loading at startup
  const pdfParse = (await import('pdf-parse')).default;
  const data = await pdfParse(buffer);
  return data.text;
}

/**
 * Parse plain text / CSV files.
 */
function parseText(buffer: Buffer): string {
  return buffer.toString('utf-8');
}

/**
 * Get the MIME type from filename extension.
 */
export function getMimeType(filename: string): string | null {
  const ext = filename.split('.').pop()?.toLowerCase();
  switch (ext) {
    case 'pdf':
      return 'application/pdf';
    case 'txt':
      return 'text/plain';
    case 'csv':
      return 'text/csv';
    case 'md':
      return 'text/markdown';
    default:
      return null;
  }
}

/**
 * Validate that a file type is supported.
 */
export function isSupportedFileType(mimeType: string): boolean {
  return [
    'application/pdf',
    'text/plain',
    'text/csv',
    'text/markdown',
  ].includes(mimeType);
}

/**
 * Max file size: 10MB
 */
export const MAX_FILE_SIZE = 10 * 1024 * 1024;

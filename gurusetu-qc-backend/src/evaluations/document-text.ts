import { BadRequestException, Logger } from '@nestjs/common';
import { extname } from 'path';
import * as mammoth from 'mammoth';
import type * as Unpdf from 'unpdf' with { 'resolution-mode': 'import' };

/** Same ceiling as pasted text (CreateTextEvaluationDto.text). */
export const MAX_DOCUMENT_CHARS = 180_000;

/** Same floor the "Text" tab enforces; below this there is nothing to audit. */
const MIN_DOCUMENT_CHARS = 40;

const DOCX_MIME =
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

const logger = new Logger('DocumentText');

export type DocumentKind = 'docx' | 'pdf';

/** Returns the document kind, or null when the file is not a Word/PDF file. */
export function detectDocumentKind(
  mime: string,
  filename: string,
): DocumentKind | null {
  const ext = extname(filename).toLowerCase();
  if (ext === '.docx' || mime === DOCX_MIME) return 'docx';
  if (ext === '.pdf' || mime === 'application/pdf') return 'pdf';
  if (ext === '.doc' || mime === 'application/msword') {
    throw new BadRequestException(
      'Old Word files (.doc) are not supported. In Word, use Save As and choose .docx or PDF.',
    );
  }
  return null;
}

/**
 * Pulls plain text out of a Word or PDF file. Every failure is a 400 with a
 * message the person uploading can act on.
 */
export async function extractDocumentText(
  kind: DocumentKind,
  buffer: Buffer,
): Promise<string> {
  // unpdf is ESM-only, so it has to be loaded with a dynamic import. Outside the
  // try block: a failure to load it is our fault, not a damaged file.
  const unpdf = kind === 'pdf' ? await import('unpdf') : null;

  let raw: string;
  try {
    raw = unpdf ? await readPdf(unpdf, buffer) : await readDocx(buffer);
  } catch (err) {
    logger.warn(`Could not read ${kind}: ${(err as Error)?.message}`);
    if ((err as Error)?.name === 'PasswordException') {
      throw new BadRequestException(
        'This PDF is password-protected. Remove the password and upload it again.',
      );
    }
    throw new BadRequestException(
      `Could not read this ${kind === 'docx' ? 'Word' : 'PDF'} file. It may be damaged or password-protected.`,
    );
  }

  const text = tidy(raw);
  if (text.length < MIN_DOCUMENT_CHARS) {
    throw new BadRequestException(
      'No readable text found in this file. If it is a scan or an image, paste the transcript in the Text tab instead.',
    );
  }
  if (text.length > MAX_DOCUMENT_CHARS) {
    throw new BadRequestException(
      `This file has ${text.length} characters of text; the limit is ${MAX_DOCUMENT_CHARS}.`,
    );
  }
  return text;
}

async function readPdf(
  { extractText, getDocumentProxy }: typeof Unpdf,
  buffer: Buffer,
): Promise<string> {
  const pdf = await getDocumentProxy(new Uint8Array(buffer));
  const { text } = await extractText(pdf, { mergePages: false });
  return text.join('\n\n');
}

/** The parts of mammoth's document tree that we read. */
interface DocxNode {
  type: string;
  value?: string;
  children?: DocxNode[];
}

async function readDocx(buffer: Buffer): Promise<string> {
  // mammoth.extractRawText puts every table cell on its own line, which
  // scrambles storyboard scripts (Sketch | On screen | Narration). Walk the
  // parsed document instead, so that the cells of a row stay together.
  let root: DocxNode | undefined;
  await mammoth.convertToHtml(
    { buffer },
    {
      transformDocument: (doc: DocxNode) => {
        root = doc;
        return { ...doc, children: [] };
      },
    },
  );
  return root ? blocksToText(root.children ?? [], '\n\n') : '';
}

function blocksToText(nodes: DocxNode[], separator: string): string {
  return nodes
    .map((n) => (n.type === 'table' ? tableToText(n) : inlineText(n)))
    .filter((s) => s.trim())
    .join(separator);
}

function tableToText(table: DocxNode): string {
  return (table.children ?? [])
    .map((row) =>
      (row.children ?? [])
        .map((cell) => blocksToText(cell.children ?? [], '\n').trim())
        .filter(Boolean)
        .join(' | '),
    )
    .filter(Boolean)
    .join('\n');
}

function inlineText(node: DocxNode): string {
  if (node.type === 'text') return node.value ?? '';
  if (node.type === 'tab') return '\t';
  if (node.type === 'break') return '\n';
  return (node.children ?? []).map(inlineText).join('');
}

function tidy(text: string): string {
  return text
    .replace(/\r\n?/g, '\n')
    .replaceAll('\0', '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

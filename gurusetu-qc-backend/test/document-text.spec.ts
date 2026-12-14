import PDFDocument from 'pdfkit';
import JSZip from 'jszip';
import {
  detectDocumentKind,
  extractDocumentText,
} from '../src/evaluations/document-text';

const SENTENCE =
  'Students who could define a karyotype froze when they met a real patient case.';

const para = (t: string) => `<w:p><w:r><w:t>${t}</w:t></w:r></w:p>`;

async function docx(body: string): Promise<Buffer> {
  const zip = new JSZip();
  zip.file(
    '[Content_Types].xml',
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
  );
  zip.file(
    '_rels/.rels',
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="r1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
  );
  zip.file(
    'word/document.xml',
    `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`,
  );
  return zip.generateAsync({ type: 'nodebuffer' });
}

function pdf(text: string, options: PDFKit.PDFDocumentOptions = {}) {
  return new Promise<Buffer>((resolve) => {
    const doc = new PDFDocument(options);
    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    if (text) doc.text(text);
    doc.end();
  });
}

describe('detectDocumentKind', () => {
  it('goes by extension even when the browser sends a generic type', () => {
    const generic = 'application/octet-stream';
    expect(detectDocumentKind(generic, 'Script.DOCX')).toBe('docx');
    expect(detectDocumentKind(generic, 'script.pdf')).toBe('pdf');
    expect(detectDocumentKind('text/plain', 'script.txt')).toBeNull();
  });

  it('tells people how to convert old .doc files', () => {
    expect(() => detectDocumentKind('application/msword', 'a.doc')).toThrow(
      /Save As/,
    );
  });
});

describe('extractDocumentText', () => {
  it('reads Word paragraphs and keeps the cells of a table row together', async () => {
    const cell = (t: string) => `<w:tc>${para(t)}</w:tc>`;
    const row = (...c: string[]) => `<w:tr>${c.map(cell).join('')}</w:tr>`;
    const file = await docx(
      para(SENTENCE) +
        `<w:tbl>${row('On screen', 'Narration')}${row('Talking head', 'Good morning.')}</w:tbl>`,
    );
    expect(await extractDocumentText('docx', file)).toBe(
      `${SENTENCE}\n\nOn screen | Narration\nTalking head | Good morning.`,
    );
  });

  it('reads PDF text', async () => {
    const text = await extractDocumentText('pdf', await pdf(SENTENCE));
    expect(text.replace(/\s+/g, ' ')).toBe(SENTENCE);
  });

  it('rejects a PDF with no text, such as a scan', async () => {
    await expect(extractDocumentText('pdf', await pdf(''))).rejects.toThrow(
      /No readable text/,
    );
  });

  it('rejects a password-protected PDF', async () => {
    const file = await pdf(SENTENCE, { userPassword: 'secret' });
    await expect(extractDocumentText('pdf', file)).rejects.toThrow(
      /Remove the password/,
    );
  });

  it('rejects damaged files', async () => {
    const junk = Buffer.from('not a real document');
    await expect(extractDocumentText('docx', junk)).rejects.toThrow(
      /Could not read this Word file/,
    );
    await expect(extractDocumentText('pdf', junk)).rejects.toThrow(
      /Could not read this PDF file/,
    );
  });

  it('applies the same length limit as pasted text', async () => {
    const file = await docx(para('word '.repeat(40_000)));
    await expect(extractDocumentText('docx', file)).rejects.toThrow(/limit/);
  });
});

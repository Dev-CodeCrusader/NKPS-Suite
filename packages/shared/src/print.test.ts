import { PDFDocument } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import {
  buildSumatraSettings,
  countPdfPagesFromBytes,
  countSelectedPages,
  effectivePages,
  isValidPageRange,
  normalizePageRange,
  normalizePrintOptions,
  resolvePdfPageCount,
  validatePrintOptions,
} from './print.js';

describe('print shared helpers', () => {
  it('builds Sumatra settings from options', () => {
    const settings = buildSumatraSettings({
      copies: 3,
      colourMode: 'colour',
      duplexMode: 'duplexlong',
      paperSize: 'A3',
      orientation: 'landscape',
      fit: 'shrink',
      pageRange: '1-3, 5',
    });
    expect(settings).toBe('3x,color,duplexlong,landscape,paper=A3,shrink,1-3,5');
  });

  it('uses monochrome, simplex, fit and A4 defaults', () => {
    expect(buildSumatraSettings({})).toBe('monochrome,simplex,paper=A4,fit');
  });

  it('omits copy token for a single copy', () => {
    expect(buildSumatraSettings({ copies: 1 })).toBe('monochrome,simplex,paper=A4,fit');
  });

  it('validates capability rules', () => {
    const mono = { colour: false, duplex: false, paperSizes: ['A4'] };
    expect(
      validatePrintOptions(
        { colourMode: 'colour', duplexMode: 'duplexlong', paperSize: 'A3' },
        { capabilities: mono, canUseColour: true },
      ).errors,
    ).toEqual([
      'This printer does not support colour printing.',
      'This printer does not support double-sided printing.',
      'This printer does not support A3 paper.',
    ]);

    const colour = { colour: true, duplex: true, paperSizes: ['A4', 'A3'] };
    expect(
      validatePrintOptions(
        {
          colourMode: 'colour',
          duplexMode: 'duplexshort',
          paperSize: 'a3',
          copies: 2,
          pageRange: '1-2,4',
        },
        { capabilities: colour, canUseColour: true, maxCopies: 5 },
      ).ok,
    ).toBe(true);
  });

  it('rejects colour without permission or when printer is monochrome', () => {
    expect(
      validatePrintOptions(
        { colourMode: 'colour' },
        { capabilities: { colour: true }, canUseColour: false },
      ).errors,
    ).toContain('You do not have permission to print in colour.');

    // Permission must be explicitly true; an omitted flag is treated as not allowed.
    expect(
      validatePrintOptions(
        { colourMode: 'colour' },
        { capabilities: { colour: true } },
      ).errors,
    ).toContain('You do not have permission to print in colour.');

    expect(
      validatePrintOptions(
        { colourMode: 'colour' },
        { capabilities: { colour: false }, canUseColour: true },
      ).ok,
    ).toBe(false);

    expect(
      validatePrintOptions(
        { colourMode: 'monochrome' },
        { capabilities: { colour: false } },
      ).ok,
    ).toBe(true);
  });

  it('checks copy limits and page ranges', () => {
    expect(validatePrintOptions({ copies: 0 }, { maxCopies: 5 }).errors.length).toBeGreaterThan(0);
    expect(validatePrintOptions({ copies: 6 }, { maxCopies: 5 }).errors).toContain(
      'Copies cannot exceed 5.',
    );
    expect(validatePrintOptions({ copies: 21 }).errors).toContain('Copies cannot exceed 20.');
    expect(validatePrintOptions({ copies: 5, pageRange: '1-3,5' }, { maxCopies: 5 }).ok).toBe(
      true,
    );
    expect(validatePrintOptions({ pageRange: '3-1' }).ok).toBe(false);
    expect(validatePrintOptions({ pageRange: 'abc' }).ok).toBe(false);
    expect(validatePrintOptions({ pageRange: '1-2-3' }).ok).toBe(false);
    expect(validatePrintOptions({ pageRange: '1000001' }).ok).toBe(false);
  });

  it('normalizes page ranges and options', () => {
    expect(normalizePageRange(' 1 - 3 ,, 5 ,')).toBe('1-3,5');
    expect(isValidPageRange('1-3,5')).toBe(true);
    expect(isValidPageRange('2-')).toBe(true);
    expect(isValidPageRange('0-2')).toBe(false);
    expect(isValidPageRange('1-2-3')).toBe(false);
    expect(isValidPageRange('1-1000001')).toBe(false);
    expect(normalizePrintOptions({ copies: 2.9, paperSize: ' a4 ', colourMode: 'colour' })).toEqual({
      copies: 2,
      colourMode: 'colour',
      duplexMode: 'simplex',
      paperSize: 'A4',
      orientation: 'auto',
      fit: 'fit',
      pageRange: '',
      pageCount: null,
    });
  });

  it('counts selected pages and effective pages including overlapping or out-of-bounds ranges', () => {
    expect(countSelectedPages('', 5)).toBe(5);
    expect(countSelectedPages('2-4,4-5', 5)).toBe(4);
    expect(countSelectedPages('1-2,3-5', 5)).toBe(5);
    expect(countSelectedPages('3,1-2', 5)).toBe(3);
    expect(countSelectedPages('2-', 5)).toBe(4);
    expect(countSelectedPages('1-10', 5)).toBe(5);
    expect(countSelectedPages('6-10', 5)).toBe(1);
    expect(countSelectedPages('0-2', 5)).toBe(5);
    expect(effectivePages({ ...normalizePrintOptions({ pageCount: 5, pageRange: '2-3', copies: 2 }) })).toBe(4);
  });

  it('counts pages in an uncompressed PDF', () => {
    const pdf = '%PDF-1.4\n/Type /Page\n/Type /Pages\n/Type/Page\n%%EOF';
    expect(countPdfPagesFromBytes(pdf)).toBe(2);
    expect(countPdfPagesFromBytes('not a pdf')).toBeNull();
  });

  it('resolves accurate page counts for compressed PDFs with pdf-lib', async () => {
    const doc = await PDFDocument.create();
    doc.addPage();
    doc.addPage();
    doc.addPage();
    const bytes = await doc.save();
    expect(await resolvePdfPageCount(bytes)).toBe(3);
    expect(await resolvePdfPageCount(bytes.buffer as ArrayBuffer)).toBe(3);
    // Falls back to the simple parser when pdf-lib cannot read the bytes.
    expect(await resolvePdfPageCount(new TextEncoder().encode('%PDF-1.4\n/Type /Page\n%%EOF'))).toBe(1);
    expect(await resolvePdfPageCount(new TextEncoder().encode('not a pdf'))).toBeNull();
  });
});

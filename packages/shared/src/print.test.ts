import { describe, expect, it } from 'vitest';
import {
  buildSumatraSettings,
  countPdfPagesFromBytes,
  isValidPageRange,
  normalizePageRange,
  normalizePrintOptions,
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

    expect(
      validatePrintOptions(
        { colourMode: 'colour' },
        { capabilities: { colour: false }, canUseColour: true },
      ).ok,
    ).toBe(false);
  });

  it('checks copy limits and page ranges', () => {
    expect(validatePrintOptions({ copies: 0 }, { maxCopies: 5 }).errors.length).toBeGreaterThan(0);
    expect(validatePrintOptions({ copies: 6 }, { maxCopies: 5 }).errors).toContain(
      'Copies cannot exceed 5.',
    );
    expect(validatePrintOptions({ copies: 5, pageRange: '1-3,5' }, { maxCopies: 5 }).ok).toBe(
      true,
    );
    expect(validatePrintOptions({ pageRange: '3-1' }).ok).toBe(false);
    expect(validatePrintOptions({ pageRange: 'abc' }).ok).toBe(false);
  });

  it('normalizes page ranges and options', () => {
    expect(normalizePageRange(' 1 - 3 ,, 5 ,')).toBe('1-3,5');
    expect(isValidPageRange('1-3,5')).toBe(true);
    expect(isValidPageRange('2-')).toBe(true);
    expect(isValidPageRange('0-2')).toBe(false);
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

  it('counts pages in an uncompressed PDF', () => {
    const pdf = '%PDF-1.4\n/Type /Page\n/Type /Pages\n/Type/Page\n%%EOF';
    expect(countPdfPagesFromBytes(pdf)).toBe(2);
    expect(countPdfPagesFromBytes('not a pdf')).toBeNull();
  });
});

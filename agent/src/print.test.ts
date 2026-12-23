import { describe, expect, it } from 'vitest';
import {
  buildSumatraArgs,
  detectExtension,
  isPdfFile,
  parsePrintPayload,
  plainPrintFailure,
  printerUnavailableReason,
} from './print.js';

describe('agent print helpers', () => {
  it('maps printer status strings to blocking plain-language reasons', () => {
    expect(printerUnavailableReason('Normal')).toBeNull();
    expect(printerUnavailableReason('Unknown')).toBeNull();
    expect(printerUnavailableReason('Offline')).toBe('offline');
    expect(printerUnavailableReason('PaperJam')).toBe('paper jam');
    expect(printerUnavailableReason('Not Available')).toBe('not available');
    expect(printerUnavailableReason('Paused')).toBe('paused');
    expect(printerUnavailableReason('Error')).toBe('reporting an error');
  });

  it('builds a plain-language failure message', () => {
    expect(plainPrintFailure('Could not find printer', 'Lab Printer')).toContain('was not found');
    expect(plainPrintFailure('Printer is offline', 'Lab Printer')).toContain('offline');
    expect(plainPrintFailure('Paper jam in tray 1', 'Lab Printer')).toContain('paper');
    expect(plainPrintFailure('Access is denied', 'Lab Printer')).toContain('denied access');
    expect(plainPrintFailure('', 'Lab Printer')).toContain('Printing failed');
  });

  it('builds SumatraPDF arguments', () => {
    expect(buildSumatraArgs('Lab Printer', '2x,color,simplex,paper=A4,fit', 'C:\\tmp\\in.pdf')).toEqual([
      '-print-to',
      'Lab Printer',
      '-silent',
      '-print-settings',
      '2x,color,simplex,paper=A4,fit',
      'C:\\tmp\\in.pdf',
    ]);
  });

  it('normalizes the print job payload and options', () => {
    const payload = parsePrintPayload({
      printJobId: 'pj-1',
      fileId: 'file-1',
      fileName: 'question.docx',
      fileMime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      printer: { windowsName: 'Lab Printer', label: 'Lab', capabilities: { colour: true } },
      options: { copies: 2, pageRange: ' 1 - 3 , 5 ', paperSize: 'a4' },
    });
    expect(payload.fileId).toBe('file-1');
    expect(payload.printer.windowsName).toBe('Lab Printer');
    expect(payload.options.copies).toBe(2);
    expect(payload.options.pageRange).toBe('1-3,5');
    expect(payload.options.paperSize).toBe('A4');
    expect(payload.options.colourMode).toBe('monochrome');
    expect(() => parsePrintPayload({ fileId: 'x' })).toThrow(/Windows printer/);
  });

  it('detects file extensions and PDFs', () => {
    expect(detectExtension('letter.PDF', null)).toBe('pdf');
    expect(detectExtension('photo.jpeg', null)).toBe('jpg');
    expect(detectExtension('file', 'image/png')).toBe('png');
    expect(detectExtension('file', null)).toBe('bin');
    expect(isPdfFile('pdf', null)).toBe(true);
    expect(isPdfFile('docx', 'application/pdf')).toBe(true);
    expect(isPdfFile('docx', null)).toBe(false);
  });
});

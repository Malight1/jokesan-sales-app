// Sending a PDF straight into WhatsApp (or any app) from a phone, using
// the phone's own share sheet. Laptops mostly can't share files, so the
// "Send PDF" buttons only show where this works.

export function canSharePdf(): boolean {
  try {
    if (typeof navigator === 'undefined' || !navigator.canShare || !navigator.share) return false;
    return navigator.canShare({ files: [new File(['%PDF'], 'test.pdf', { type: 'application/pdf' })] });
  } catch {
    return false;
  }
}

/**
 * Opens the share sheet with the PDF attached. Returns 'shared', 'cancelled'
 * (the person closed the sheet) or 'download' (sharing wasn't allowed, so the
 * file was downloaded instead for them to attach by hand).
 */
export async function sharePdf(blob: Blob, fileName: string, text?: string): Promise<'shared' | 'cancelled' | 'download'> {
  const file = new File([blob], fileName, { type: 'application/pdf' });
  try {
    await navigator.share({ files: [file], title: fileName, text });
    return 'shared';
  } catch (e: any) {
    if (e?.name === 'AbortError') return 'cancelled';
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = fileName;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
    return 'download';
  }
}

/** Turn Markdown into a branded report and save it. The desktop app builds it in its own process, the web version on its server. */
export type ReportFormat = 'pdf' | 'pptx' | 'docx';

const TYPES: Record<ReportFormat, string> = {
  pdf: 'application/pdf',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
};

async function buildReport(markdown: string, title: string, format: ReportFormat): Promise<Blob> {
  if (window.api?.generateReport) {
    const out = await window.api.generateReport({ markdown, title, format });
    if (!out.data) throw new Error(out.error || 'The report could not be made');
    return new Blob([out.data as BlobPart], { type: TYPES[format] });
  }
  const res = await fetch('/api/report/generate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-NowAIKit-Proxy': '1' },
    body: JSON.stringify({ markdown, title, format }),
  });
  if (!res.ok) throw new Error(`Report generation failed: ${res.status}`);
  return res.blob();
}

export async function downloadReport(markdown: string, title: string, format: ReportFormat, fileName?: string): Promise<void> {
  const url = URL.createObjectURL(await buildReport(markdown, title, format));
  const a = document.createElement('a');
  a.href = url;
  a.download = `${(fileName ?? title).replace(/[^a-zA-Z0-9_-]/g, '_') || 'report'}.${format}`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  // The save happens after the click returns, so the link must outlive it.
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

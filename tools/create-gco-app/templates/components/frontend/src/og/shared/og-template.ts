import { OG_HEIGHT, OG_WIDTH } from '@/og/shared/og-config.ts';

export interface OGTemplateData {
  title: string;
  description?: string;
  /** Absolute URL to logo (e.g. "https://example.com/logo.png") */
  logoUrl: string;
}

/** Escape HTML special characters to prevent injection in the template */
export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * Build the HTML template for the OG image.
 * Uses inline CSS compatible with Satori's subset of CSS (flexbox layout only).
 * Preserves the current visual design: bottom-aligned layout, slate gradient,
 * 76px title, 28px description.
 */
export function buildOGImageHTML(data: OGTemplateData): string {
  const { title, description, logoUrl } = data;
  return `<div style="display:flex;flex-direction:column;justify-content:flex-end;width:${String(OG_WIDTH)}px;height:${String(OG_HEIGHT)}px;padding:80px;background:linear-gradient(180deg,rgb(51,65,85) 0%,rgb(45,55,72) 20%,rgb(30,41,59) 40%,rgb(25,39,52) 60%,rgb(20,32,44) 80%,rgb(15,23,42) 100%);font-family:'Roboto',sans-serif;">
  <img src="${logoUrl}" width="90px" height="90px" style="width:90px;height:90px;margin-bottom:24px;" alt="logo"/>
  <div style="color:rgb(248,250,252);font-size:76px;font-weight:700;line-height:1.1;display:flex;">${escapeHtml(title)}</div>
  ${description ? `<div style="color:rgb(203,213,225);font-size:28px;font-weight:400;line-height:1.5;margin-top:16px;display:flex;">${escapeHtml(description)}</div>` : ''}
</div>`;
}

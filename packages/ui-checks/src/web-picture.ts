import type { Page } from '@playwright/test';

/** A picture as the report page holds it: whole, but a fraction of the size of its PNG file. */
export interface WebPicture {
  body: Buffer;
  contentType: string;
}

/** WebP can't hold a longer side. */
const LONGEST = 16_383;

/** Turns PNG files into WebP with the browser that took them, so the package needs no encoder of its own. */
export async function toWebPictures(page: Page, images: Buffer[]): Promise<WebPicture[]> {
  const pictures: WebPicture[] = [];
  for (const image of images) {
    const encoded = await page.evaluate(
      async ({ url, longest }) => {
        const png = await createImageBitmap(await (await fetch(url)).blob());
        if (Math.max(png.width, png.height) > longest) return undefined;
        const canvas = new OffscreenCanvas(png.width, png.height);
        canvas.getContext('2d')!.drawImage(png, 0, 0);
        const webp = await canvas.convertToBlob({ type: 'image/webp', quality: 0.75 });
        return new Promise<string>((resolve) => {
          const reader = new FileReader();
          reader.onload = () => resolve(reader.result as string);
          reader.readAsDataURL(webp);
        });
      },
      { url: `data:image/png;base64,${image.toString('base64')}`, longest: LONGEST },
    );
    pictures.push(
      encoded
        ? { body: Buffer.from(encoded.split(',')[1]!, 'base64'), contentType: 'image/webp' }
        : { body: image, contentType: 'image/png' },
    );
  }
  return pictures;
}

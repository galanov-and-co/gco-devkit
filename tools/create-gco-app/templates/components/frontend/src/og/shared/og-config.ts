/** OG image dimensions matching social platform recommendations */
export const OG_WIDTH = 1200;
export const OG_HEIGHT = 630;

/** Font definition for satori's font loading interface */
export interface FontDefinition {
  name: string;
  data: Buffer | ArrayBuffer;
  weight: 400 | 700;
  style: 'normal';
}

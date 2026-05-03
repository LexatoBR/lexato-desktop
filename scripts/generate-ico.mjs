/**
 * Gera icon.ico com resoluções 16x16, 32x32, 48x48, 256x256
 * a partir do PNG existente (assets/icon-default.png).
 *
 * Formato ICO: header + directory entries + PNG data para cada resolução.
 * Referência: https://en.wikipedia.org/wiki/ICO_(file_format)
 */
import sharp from 'sharp';
import { writeFileSync, readFileSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const SIZES = [16, 32, 48, 256];
const SOURCE = join(__dirname, '..', 'assets', 'icon-default.png');
const OUTPUT = join(__dirname, '..', 'assets', 'icon.ico');

async function generateIco() {
  const pngBuffers = await Promise.all(
    SIZES.map((size) =>
      sharp(SOURCE)
        .resize(size, size, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } })
        .png()
        .toBuffer()
    )
  );

  // ICO header: 6 bytes
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);              // reserved
  header.writeUInt16LE(1, 2);              // type = 1 (ICO)
  header.writeUInt16LE(SIZES.length, 4);   // number of images

  // Directory entries: 16 bytes each
  const dirEntries = Buffer.alloc(16 * SIZES.length);
  let dataOffset = 6 + 16 * SIZES.length;

  for (let i = 0; i < SIZES.length; i++) {
    const offset = i * 16;
    const size = SIZES[i];
    const pngData = pngBuffers[i];

    // width/height: 0 means 256
    dirEntries.writeUInt8(size === 256 ? 0 : size, offset + 0);   // width
    dirEntries.writeUInt8(size === 256 ? 0 : size, offset + 1);   // height
    dirEntries.writeUInt8(0, offset + 2);                          // color palette
    dirEntries.writeUInt8(0, offset + 3);                          // reserved
    dirEntries.writeUInt16LE(1, offset + 4);                       // color planes
    dirEntries.writeUInt16LE(32, offset + 6);                      // bits per pixel
    dirEntries.writeUInt32LE(pngData.length, offset + 8);          // image data size
    dirEntries.writeUInt32LE(dataOffset, offset + 12);             // offset to image data

    dataOffset += pngData.length;
  }

  const ico = Buffer.concat([header, dirEntries, ...pngBuffers]);
  writeFileSync(OUTPUT, ico);

  console.log(`ICO gerado: ${OUTPUT}`);
  console.log(`Resoluções: ${SIZES.map((s) => `${s}x${s}`).join(', ')}`);
  console.log(`Tamanho: ${(ico.length / 1024).toFixed(1)} KB`);
}

generateIco().catch((err) => {
  console.error('Erro ao gerar ICO:', err);
  process.exit(1);
});

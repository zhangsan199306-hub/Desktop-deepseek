/**
 * Deterministic Windows notification-area bitmap.
 * @module
 */

/** Windows tray bitmap dimensions in physical pixels. */
export const TRAY_ICON_SIZE = 16

/**
 * Create an opaque BGRA bitmap with a white H on DeepSeek blue.
 * @returns Raw pixels accepted by Electron `nativeImage.createFromBitmap`.
 */
export function createTrayBitmap(): Buffer {
  const bitmap = Buffer.alloc(TRAY_ICON_SIZE * TRAY_ICON_SIZE * 4)
  for (let y = 0; y < TRAY_ICON_SIZE; y += 1) {
    for (let x = 0; x < TRAY_ICON_SIZE; x += 1) {
      const offset = (y * TRAY_ICON_SIZE + x) * 4
      const mark = (x >= 4 && x <= 5)
        || (x >= 10 && x <= 11)
        || (y >= 7 && y <= 8 && x >= 4 && x <= 11)
      bitmap[offset] = mark ? 0xff : 0xd9
      bitmap[offset + 1] = mark ? 0xff : 0x72
      bitmap[offset + 2] = mark ? 0xff : 0x19
      bitmap[offset + 3] = 0xff
    }
  }
  return bitmap
}

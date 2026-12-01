/**
 * The shape of a screenshot file, read at build time.
 *
 * A device frame and a stage that does not jump between slides both need to
 * know a picture's aspect ratio before the page is served, and a record only
 * stores a path. `sharp` reads the header, which is cheap, and the answer is
 * cached for the life of the build because the same shot is asked about by the
 * gallery, by the profile deciding which device to draw, and by a download
 * card. `null` means the file could not be found or read; every caller falls
 * back to a fixed box rather than failing a build over a missing picture.
 */
const cache = new Map<string, Promise<number | null>>();

export function shotRatio(src: string): Promise<number | null> {
  if (!src.startsWith('/')) return Promise.resolve(null);
  let found = cache.get(src);
  if (!found) {
    found = (async () => {
      try {
        const { default: sharp } = await import('sharp');
        const { existsSync } = await import('node:fs');
        const { join } = await import('node:path');
        const root = process.cwd();
        const file = [join(root, 'public', src), join(root, 'src', 'profile', 'public', src)].find((p) =>
          existsSync(p),
        );
        if (!file) return null;
        const { width, height } = await sharp(file).metadata();
        return width && height ? width / height : null;
      } catch {
        return null;
      }
    })();
    cache.set(src, found);
  }
  return found;
}

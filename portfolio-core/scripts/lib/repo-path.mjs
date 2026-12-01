/**
 * A file path read from somebody else's repository, made safe to put in a raw
 * download address. Null when it would leave that repository: the download
 * carries the owner's GitHub token, so `..` would reach their other ones.
 */
export function repoPath(path) {
  if (typeof path !== 'string') return null;
  const parts = path.replace(/^(\.\/)+/, '').split('/');
  if (parts.some((part) => part === '' || part === '.' || part === '..' || part.includes('\\'))) return null;
  return parts.map(encodeURIComponent).join('/');
}

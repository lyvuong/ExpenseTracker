// Links from a receipt to its photo in the household's shared Immich album.
// The app only links: the photo itself never leaves Immich.

const ALBUM = /^https?:\/\/[^\s?#]+\/albums\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

/**
 * The album's own address from whatever was pasted, for example with a photo
 * still open. Undefined unless it is a web address of an Immich album.
 */
export const toAlbumUrl = (input = ''): string | undefined => ALBUM.exec(input.trim())?.[0];

export const receiptPhotoUrl = (albumUrl: string, assetId?: string): string | undefined => {
  const album = toAlbumUrl(albumUrl);
  return album && assetId ? `${album}/photos/${assetId}` : undefined;
};

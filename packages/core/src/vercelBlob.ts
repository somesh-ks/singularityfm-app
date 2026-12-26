const STORE_NAME = /^[A-Za-z0-9]{8,64}$/;

/**
 * Vercel Blob's public address, worked out from the token or the store id without asking the store,
 * or null when neither names one. The store's name is the fourth part of a read-write token
 * ("vercel_blob_rw_<name>_<secret>") and the store id without its "store_" prefix, and it is not a
 * secret: it is in every audio URL the page plays.
 */
export function vercelBlobBase(
  token: string | null | undefined,
  storeId: string | null | undefined,
): string | null {
  const fromToken = token?.startsWith("vercel_blob_rw_") ? token.split("_")[3] : undefined;
  const name = fromToken || storeId?.replace(/^store_/, "");
  if (!name || !STORE_NAME.test(name)) return null;
  return `https://${name.toLowerCase()}.public.blob.vercel-storage.com`;
}

import { oneChatOn } from "./one-chat.ts";

const THIRTY_DAYS_S = 30 * 24 * 60 * 60;

/** A message's photo never changes once sent, so the browser or phone that fetched it keeps it 30 days.
 * "private" keeps a shared cache, such as Cloudflare in front of the server, from storing it. */
export function messageMediaCacheControl(): string {
  return oneChatOn() ? `private, max-age=${THIRTY_DAYS_S}, immutable` : "private, no-store";
}

/** A client that hangs up while the file is still opening has already fired "close", so nothing else closes the
 * stream, and Node ends the server when it garbage-collects the open file handle. */
export function closeIfClientLeft(stream: { destroy(): unknown }, res: { destroyed: boolean }): void {
  if (oneChatOn() && res.destroyed) stream.destroy();
}

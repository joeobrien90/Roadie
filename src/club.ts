// Listening club: anyone signed in pastes an album link (Spotify, Apple Music,
// Bandcamp and the like) and it becomes the album of the week, with their name
// and the date. Older posts stay below as the club's history.
//
// The album's name, artist and cover come from the link's own page (its Open
// Graph tags). Only well-known music sites are fetched, over https, so a pasted
// link can't make the server reach anywhere else; any other link can still be
// posted, with the name and artist typed in.

import { z } from "zod";
import type { DB } from "./db.ts";
import type { User } from "./access.ts";

const MUSIC_SITES = [
  "open.spotify.com",
  "spotify.link",
  "music.apple.com",
  "bandcamp.com",
  "music.youtube.com",
  "youtube.com",
  "youtu.be",
  "tidal.com",
  "listen.tidal.com",
  "soundcloud.com",
  "deezer.com",
];
const isMusicSite = (host: string) => MUSIC_SITES.some((site) => host === site || host.endsWith(`.${site}`));

const SOURCES: [RegExp, string][] = [
  [/spotify/, "Spotify"],
  [/apple/, "Apple Music"],
  [/bandcamp/, "Bandcamp"],
  [/youtu/, "YouTube"],
  [/tidal/, "Tidal"],
  [/soundcloud/, "SoundCloud"],
  [/deezer/, "Deezer"],
];
const sourceOf = (host: string) => SOURCES.find(([pattern]) => pattern.test(host))?.[1] ?? host.replace(/^www\./, "");

export type Fetcher = (url: string, init?: RequestInit) => Promise<Response>;

export interface AlbumInfo {
  title: string;
  artist: string;
  image: string | null;
}

/** Reads the album's name, artist and cover from a music site's page. Null if it can't. */
export async function albumInfo(link: string, fetcher: Fetcher = fetch): Promise<AlbumInfo | null> {
  let url = new URL(link);
  // Follow a few redirects by hand (short links), checking every hop stays on a music site.
  for (let hop = 0; hop < 4; hop++) {
    if (url.protocol !== "https:" || !isMusicSite(url.hostname)) return null;
    const res = await fetcher(url.href, {
      redirect: "manual",
      signal: AbortSignal.timeout(6000),
      headers: { "user-agent": "Mozilla/5.0 (Roadie listening club)", "accept-language": "en" },
    });
    const next = res.status >= 300 && res.status < 400 ? res.headers.get("location") : null;
    if (next) {
      url = new URL(next, url);
      continue;
    }
    if (!res.ok) return null;
    return parseMeta((await res.text()).slice(0, 1_000_000), url.hostname);
  }
  return null;
}

const decode = (s: string) =>
  s
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&#x27;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .trim();
function meta(html: string, name: string): string | null {
  const tag = html.match(new RegExp(`<meta[^>]+(?:property|name)=["']${name}["'][^>]*>`, "i"))?.[0];
  const content = tag?.match(/content=["']([^"']*)["']/i)?.[1];
  return content ? decode(content) : null;
}

/** Each site words its tags a little differently; pull out album and artist where we can. */
export function parseMeta(html: string, host: string): AlbumInfo | null {
  let title = meta(html, "og:title") ?? decode(html.match(/<title>([^<]*)<\/title>/i)?.[1] ?? "");
  const description = meta(html, "og:description") ?? "";
  let image = meta(html, "og:image") ?? meta(html, "twitter:image");
  let artist = "";
  if (!title) return null;
  if (/spotify/.test(host)) {
    // "Listen to Album on Spotify. Artist · Album · 2001 · 12 songs." (the first sentence isn't always there)
    artist = description.replace(/^Listen to .*? on Spotify\.?\s*/, "").split(" · ")[0]?.trim() ?? "";
    // Some pages only have a <title>: "Listen to Abbey Road - Album by The Beatles | Spotify".
    const m = title.match(/^Listen to (.*) - (?:Album|Single|EP|Compilation) by (.*?) \| Spotify$/);
    if (m) [title, artist] = [m[1], artist || m[2]];
    // Spotify's tag points at the 300px cover; the same image comes at 640px.
    if (image) image = image.replace("ab67616d00001e02", "ab67616d0000b273");
  } else if (/apple/.test(host)) {
    // "Album by Artist on Apple Music"
    const m = title.match(/^(.*) by (.*?)(?: on Apple Music)?$/);
    if (m) [title, artist] = [m[1], m[2]];
  } else if (/bandcamp/.test(host)) {
    // "Album, by Artist"
    const m = title.match(/^(.*), by (.*)$/);
    if (m) [title, artist] = [m[1], m[2]];
  } else {
    title = title.replace(/ - YouTube( Music)?$/, "");
  }
  return { title: title.slice(0, 200), artist: artist.slice(0, 200), image: image && /^https:\/\//.test(image) ? image : null };
}

const PostInput = z.object({
  url: z
    .string()
    .trim()
    .url("paste a link to the album")
    .refine((u) => u.startsWith("https://"), "links need to start with https://"),
  title: z.string().trim().max(200).optional(),
  artist: z.string().trim().max(200).optional(),
  note: z.string().trim().max(500).optional(),
});

export interface AlbumPost {
  id: number;
  url: string;
  title: string;
  artist: string;
  image_url: string | null;
  source: string;
  note: string;
  posted_by_name: string;
  posted_at: string;
}

/** Posts the new album of the week. Typed-in name and artist win over what the link's page says. */
export async function postAlbum(db: DB, user: User, raw: unknown, fetcher: Fetcher = fetch): Promise<AlbumPost> {
  const input = PostInput.parse(raw);
  const host = new URL(input.url).hostname;
  const info = await albumInfo(input.url, fetcher).catch(() => null);
  const title = input.title || info?.title;
  if (!title) throw new Error("Couldn't read the album from that link. Type the album and artist in and post it again.");
  const id = Number(
    db
      .prepare(
        "INSERT INTO album_posts (url, title, artist, image_url, source, note, posted_by_email, posted_by_name, posted_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .run(input.url, title, input.artist || info?.artist || "", info?.image ?? null, sourceOf(host), input.note ?? "", user.email, user.name, new Date().toISOString())
      .lastInsertRowid,
  );
  return listAlbums(db).find((p) => p.id === id)!;
}

/** Newest first: the first one is the album of the week. */
export function listAlbums(db: DB, limit = 60): AlbumPost[] {
  return db
    .prepare("SELECT id, url, title, artist, image_url, source, note, posted_by_name, posted_at FROM album_posts ORDER BY posted_at DESC, id DESC LIMIT ?")
    .all(limit) as unknown as AlbumPost[];
}

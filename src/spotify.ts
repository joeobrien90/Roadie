// Spotify import through the official Web API.
//
// Platform constraints (Feb 2026 Development Mode rules), which shape this design:
//   - Playlist contents come from GET /playlists/{id}/items, and only for
//     playlists the signed-in user owns or collaborates on. So we need a user
//     login, not app-only credentials.
//   - We use Authorization Code with PKCE: only SPOTIFY_CLIENT_ID is needed, no
//     client secret is stored, and the token lives in memory for this process.
//   - Batch GET /tracks?ids= is gone, so track links are fetched one at a time.
// For playlists the band doesn't own, paste a list or a CSV export instead
// (see parseTrackList in songbook.ts).

import { createHash, randomBytes } from "node:crypto";
import type { ImportTrack } from "./songbook.ts";

const AUTH_URL = "https://accounts.spotify.com/authorize";
const TOKEN_URL = "https://accounts.spotify.com/api/token";
const API = "https://api.spotify.com/v1";
const SCOPES = "playlist-read-private playlist-read-collaborative";

export const spotifyConfigured = () => Boolean(process.env.SPOTIFY_CLIENT_ID);
// Spotify only allows loopback redirect URIs as 127.0.0.1, not "localhost".
export const redirectUri = () => process.env.SPOTIFY_REDIRECT_URI ?? `http://127.0.0.1:${process.env.PORT ?? 3000}/api/spotify/callback`;

let pending: { state: string; verifier: string } | null = null;
let token: { access: string; refresh?: string; expires: number } | null = null;

export const spotifyConnected = () => Boolean(token);

const b64url = (buf: Buffer) => buf.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

export function loginUrl(): string {
  const verifier = b64url(randomBytes(48));
  const state = b64url(randomBytes(16));
  pending = { state, verifier };
  const params = new URLSearchParams({
    client_id: process.env.SPOTIFY_CLIENT_ID ?? "",
    response_type: "code",
    redirect_uri: redirectUri(),
    scope: SCOPES,
    state,
    code_challenge_method: "S256",
    code_challenge: b64url(createHash("sha256").update(verifier).digest()),
  });
  return `${AUTH_URL}?${params}`;
}

async function tokenRequest(body: Record<string, string>) {
  const res = await fetch(TOKEN_URL, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(body) });
  if (!res.ok) throw new Error(`Spotify sign-in failed (${res.status})`);
  const json = (await res.json()) as { access_token: string; refresh_token?: string; expires_in: number };
  token = { access: json.access_token, refresh: json.refresh_token ?? token?.refresh, expires: Date.now() + (json.expires_in - 60) * 1000 };
}

export async function handleCallback(code: string | undefined, state: string | undefined): Promise<void> {
  if (!pending || !code || state !== pending.state) throw new Error("Spotify sign-in didn't match the request we sent. Try connecting again.");
  const { verifier } = pending;
  pending = null;
  await tokenRequest({ grant_type: "authorization_code", code, redirect_uri: redirectUri(), client_id: process.env.SPOTIFY_CLIENT_ID ?? "", code_verifier: verifier });
}

async function accessToken(): Promise<string> {
  if (!token) throw new SpotifyError("Connect Spotify first (the link is under Import on the Songbook page).");
  if (Date.now() > token.expires && token.refresh) {
    await tokenRequest({ grant_type: "refresh_token", refresh_token: token.refresh, client_id: process.env.SPOTIFY_CLIENT_ID ?? "" });
  }
  return token!.access;
}

export class SpotifyError extends Error {}

async function get<T>(url: string): Promise<T> {
  const res = await fetch(url.startsWith("http") ? url : `${API}${url}`, { headers: { authorization: `Bearer ${await accessToken()}` } });
  if (res.status === 403) throw new SpotifyError("Spotify only shares the tracks of playlists you own or collaborate on. For other playlists, paste the list or a CSV export instead.");
  if (res.status === 404) throw new SpotifyError("Spotify couldn't find that playlist or track.");
  if (!res.ok) throw new SpotifyError(`Spotify request failed (${res.status}).`);
  return (await res.json()) as T;
}

export interface SpotifyLinks {
  playlists: string[];
  tracks: string[];
}

export function parseSpotifyLinks(text: string): SpotifyLinks {
  const ids = (kind: string) =>
    [...text.matchAll(new RegExp(`(?:open\\.spotify\\.com/(?:intl-[a-z]{2}/)?${kind}/|spotify:${kind}:)([A-Za-z0-9]{22})`, "g"))].map((m) => m[1]);
  return { playlists: [...new Set(ids("playlist"))], tracks: [...new Set(ids("track"))] };
}

interface SpotifyTrack {
  type?: string;
  name: string;
  duration_ms: number;
  artists: { name: string }[];
}
// /items returns { item }, older responses used { track }; accept both.
interface PlaylistPage {
  items: { item?: SpotifyTrack | null; track?: SpotifyTrack | null }[];
  next: string | null;
}

const toImport = (t: SpotifyTrack): ImportTrack => ({ title: t.name, artist: t.artists[0]?.name ?? "", duration_ms: t.duration_ms });

export async function fetchSpotifyTracks(links: SpotifyLinks): Promise<ImportTrack[]> {
  const out: ImportTrack[] = [];
  for (const id of links.playlists) {
    let url: string | null = `/playlists/${id}/items?limit=50`;
    for (let page = 0; url && page < 40; page++) {
      const data: PlaylistPage = await get<PlaylistPage>(url);
      for (const entry of data.items) {
        const t = entry.item ?? entry.track;
        if (t && (t.type ?? "track") === "track") out.push(toImport(t)); // skip podcast episodes
      }
      url = data.next;
    }
  }
  for (const id of links.tracks) out.push(toImport(await get<SpotifyTrack>(`/tracks/${id}`)));
  return out;
}

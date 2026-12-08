import { test } from "node:test";
import assert from "node:assert/strict";
import { openDb } from "../src/db.ts";
import { albumInfo, listAlbums, parseMeta, postAlbum, type Fetcher } from "../src/club.ts";
import { heatOf, listPoll, proposeDate, voteFor } from "../src/practice.ts";

const page = (title: string, description: string, image: string) =>
  `<html><head><meta property="og:title" content="${title}"><meta property="og:description" content="${description}"><meta property="og:image" content="${image}"></head></html>`;

test("album name, artist and cover come out of each music site's page", () => {
  const spotify = parseMeta(page("Crooked Rain, Crooked Rain", "Listen to Crooked Rain, Crooked Rain on Spotify. Pavement · Album · 1994 · 12 songs.", "https://i.scdn.co/image/ab67616d00001e02abc"), "open.spotify.com");
  assert.deepEqual(spotify, { title: "Crooked Rain, Crooked Rain", artist: "Pavement", image: "https://i.scdn.co/image/ab67616d0000b273abc" });
  const titleOnly = parseMeta(`<html><head><title>Listen to Abbey Road (Remastered 2009) - Album by The Beatles | Spotify</title></head></html>`, "open.spotify.com");
  assert.deepEqual([titleOnly?.title, titleOnly?.artist], ["Abbey Road (Remastered 2009)", "The Beatles"]);
  assert.deepEqual(parseMeta(page("Doolittle by Pixies on Apple Music", "", "https://is1.mzstatic.com/x.jpg"), "music.apple.com")?.artist, "Pixies");
  assert.deepEqual(parseMeta(page("Keep It Like a Secret, by Built to Spill", "", "https://f4.bcbits.com/x.jpg"), "builttospill.bandcamp.com")?.title, "Keep It Like a Secret");
});

test("only music sites are fetched, over https, and redirects can't leave them", async () => {
  const asked: string[] = [];
  const fetcher: Fetcher = async (url) => {
    asked.push(url);
    if (url.includes("spotify.link")) return new Response(null, { status: 302, headers: { location: "https://169.254.169.254/latest" } });
    return new Response(page("X", "", "https://i.scdn.co/x"), { status: 200 });
  };
  assert.equal(await albumInfo("https://example.com/album", fetcher), null);
  assert.equal(await albumInfo("http://open.spotify.com/album/1", fetcher), null);
  assert.equal(await albumInfo("https://spotify.link/abc", fetcher), null, "a redirect off the music sites stops there");
  assert.deepEqual(asked, ["https://spotify.link/abc"]);
});

test("the newest post is the album of the week; typed-in names win; other links need a name", async () => {
  const db = openDb(":memory:");
  const dana = { email: "dana@example.com", name: "Dana" };
  const fetcher: Fetcher = async () => new Response(page("Doolittle by Pixies on Apple Music", "", "https://is1.mzstatic.com/x.jpg"));
  await postAlbum(db, dana, { url: "https://music.apple.com/us/album/doolittle/1", note: "for Where Is My Mind" }, fetcher);
  await postAlbum(db, { email: "sam@example.com", name: "Sam" }, { url: "https://music.apple.com/us/album/x/2", title: "Surfer Rosa" }, fetcher);
  const [week, older] = listAlbums(db);
  assert.equal(week.title, "Surfer Rosa");
  assert.equal(week.posted_by_name, "Sam");
  assert.equal(older.artist, "Pixies");
  assert.equal(older.source, "Apple Music");
  await assert.rejects(postAlbum(db, dana, { url: "https://example.com/some-album" }, fetcher), /Type the album/);
  await postAlbum(db, dana, { url: "https://example.com/some-album", title: "Live at the Grange", artist: "Us" }, fetcher);
  assert.equal(listAlbums(db)[0].image_url, null);
});

test("proposing a day counts as your thumbs up; everyone gets one per day; no past days", () => {
  const db = openDb(":memory:");
  const now = new Date("2026-12-08T12:00:00");
  const [dana, sam] = [{ email: "d@x", name: "Dana" }, { email: "s@x", name: "Sam" }];
  proposeDate(db, dana, "2026-12-12", now);
  voteFor(db, sam, "2026-12-12", now);
  assert.throws(() => voteFor(db, sam, "2026-12-12", now), /already in/);
  assert.throws(() => voteFor(db, sam, "2026-12-20", now), /Nobody's proposed/);
  assert.throws(() => proposeDate(db, sam, "2026-12-01", now), /already gone/);
  const [day] = listPoll(db, sam, "2026-12-01");
  assert.deepEqual([day.date, day.count, day.voters, day.mine], ["2026-12-12", 2, ["Dana", "Sam"], true]);
});

test("heat: more than three glows, and within five days only the most popular does", () => {
  const heat = heatOf([
    { date: "2026-12-10", count: 5 },
    { date: "2026-12-13", count: 6 }, // beats the 10th, three days away
    { date: "2026-12-15", count: 4 }, // two days from the 13th: no glow
    { date: "2026-12-22", count: 4 }, // nine days on: glows
    { date: "2026-12-28", count: 3 }, // three isn't enough
  ]);
  assert.deepEqual([...heat.keys()].sort(), ["2026-12-13", "2026-12-22"]);
  assert.ok(heat.get("2026-12-13")! > heat.get("2026-12-22")!);
  assert.deepEqual([...heatOf([{ date: "2026-12-10", count: 4 }, { date: "2026-12-12", count: 4 }]).keys()], ["2026-12-10"], "ties go to the earlier day");
});

test("the demo's sample poll glows on the 6th from today, not the 8th, and on the 17th", async () => {
  const { addDemoClubAndPoll, seededMemoryDb } = await import("../src/seed.ts");
  const db = seededMemoryDb();
  const today = new Date("2026-12-08T12:00:00");
  addDemoClubAndPoll(db, today);
  const hot = listPoll(db, { email: "visitor@x", name: "Visitor" }, "2026-12-01").filter((d) => d.heat).map((d) => d.date);
  assert.deepEqual(hot, ["2026-12-14", "2026-12-25"]);
  assert.equal(listAlbums(db)[0].title, "Crooked Rain, Crooked Rain");
});

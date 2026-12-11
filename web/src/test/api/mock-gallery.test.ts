/** The mock server's gallery and favourite folders (src/api/mock-gallery.ts), through the mock client. */
import { beforeEach, describe, expect, it } from "vitest";
import { createMockClient, resetMockDB } from "@/api/mock";
import type { OpenplaceApi } from "@/api/interface";
import { ApiError } from "@/api/types";
import { installLocalStorage } from "../components/helpers/dom";

let api: OpenplaceApi;

async function as(username: string) {
  await api.login({ username, password: "any-password" });
}

async function status(promise: Promise<unknown>): Promise<number> {
  try {
    await promise;
  } catch (error) {
    return error instanceof ApiError ? error.status : -1;
  }
  return 200;
}

beforeEach(() => {
  installLocalStorage();
  resetMockDB();
  api = createMockClient();
});

describe("mock gallery", () => {
  it("lists what is published, newest first, without removed entries; signed out too", async () => {
    const page = await api.getGallery();
    expect(page.entries.map((entry) => entry.title)).toEqual(["Cat", "Ocean wave border, repeat it sideways", "Gold star", "Creeper face", "Red mushroom"]);
    expect(page).toMatchObject({ nextBefore: null, nextOffset: null, limits: { maxEntries: 10 } });
    expect(page.entries[0]).toMatchObject({ author: { id: 8 }, width: 8, height: 9, imports: 3 });
    expect(api.galleryImageUrl(page.entries[0]!, "thumb")).toMatch(/^data:image\/png;base64,/);
  });

  it("searches title, tags and author, and sorts by imports", async () => {
    expect((await api.getGallery({ q: "SMALL" })).entries.map((entry) => entry.id)).toEqual([3, 1]);
    expect((await api.getGallery({ q: "creeper" })).entries.map((entry) => entry.id)).toEqual([2]);
    expect((await api.getGallery({ q: "no such thing" })).entries).toEqual([]);
    expect((await api.getGallery({ sort: "popular" })).entries.map((entry) => entry.imports)).toEqual([42, 17, 5, 3, 0]);
    expect((await api.getGallery({ before: 3 })).entries.map((entry) => entry.id)).toEqual([2, 1]);
  });

  it("counts an import once per account and never the author's", async () => {
    await as("demo");
    expect(await api.importGalleryTemplate(1)).toEqual({ imports: 43, counted: true });
    expect(await api.importGalleryTemplate(1)).toEqual({ imports: 43, counted: false });
    expect(await api.importGalleryTemplate(3)).toEqual({ imports: 5, counted: false });
    expect(await status(api.importGalleryTemplate(6))).toBe(404);
  });

  it("publishes an account template and lists it under the author's own, with the removed one", async () => {
    await as("demo");
    const [template] = (await api.getTemplates()).templates;
    const { entry } = await api.publishGalleryTemplate({ templateId: template!.id, title: "  My   heart ", description: "Red", tags: ["#Love", "love", "tiny"] });
    expect(entry).toMatchObject({ title: "My heart", description: "Red", tags: ["love", "tiny"], width: template!.w, height: template!.h, gx: template!.gx, gy: template!.gy, imports: 0 });
    expect((await api.getGallery()).entries[0]!.id).toBe(entry.id);
    const mine = await api.getMyGallery();
    expect(mine.entries.map((row) => [row.title, row.removed])).toEqual([
      ["My heart", false],
      ["Old logo", true],
      ["Gold star", false],
    ]);
  });

  it("refuses a bad title, bad tags, an unknown template and a signed-out caller", async () => {
    expect(await status(api.getMyGallery())).toBe(401);
    await as("demo");
    const id = (await api.getTemplates()).templates[0]!.id;
    expect(await status(api.publishGalleryTemplate({ templateId: id, title: "ab" }))).toBe(400);
    expect(await status(api.publishGalleryTemplate({ templateId: id, title: "Fine", tags: ["a b"] }))).toBe(400);
    expect(await status(api.publishGalleryTemplate({ templateId: id, title: "Fine", tags: ["a1", "b2", "c3", "d4", "e5", "f6"] }))).toBe(400);
    expect(await status(api.publishGalleryTemplate({ templateId: 9999, title: "Fine" }))).toBe(404);
  });

  it("the author deletes for good, staff take down, anyone else is refused", async () => {
    await as("demo");
    expect(await status(api.deleteGalleryTemplate(1))).toBe(403);
    expect(await status(api.reportGalleryTemplate(3))).toBe(400);
    expect(await api.reportGalleryTemplate(1)).toEqual({ success: true });
    expect(await api.deleteGalleryTemplate(3)).toEqual({ success: true });
    expect((await api.getMyGallery()).entries.map((entry) => entry.id)).toEqual([6]);
    await as("moderator");
    expect(await api.deleteGalleryTemplate(1)).toEqual({ success: true });
    expect((await api.getGallery()).entries.map((entry) => entry.id)).toEqual([5, 4, 2]);
    await as("admin");
    expect((await api.getMyGallery()).entries.find((entry) => entry.id === 1)).toMatchObject({ removed: true });
  });
});

describe("mock favourite folders", () => {
  it("creates, renames and deletes folders; /me lists them and files the favourites", async () => {
    await as("demo");
    const before = await api.getMe();
    expect(before).toMatchObject({ favoriteFolders: [], maxFavoriteFolders: 20 });
    const { folder } = await api.createFavoriteFolder("  Cities ");
    expect(folder).toMatchObject({ name: "Cities", position: 0 });
    const second = (await api.createFavoriteFolder("Builds")).folder;
    await api.renameFavoriteFolder(second.id, "Art");
    const { id: favorite } = await api.addFavoriteLocation({ latitude: 1, longitude: 2, name: "Spot" });
    await api.moveFavoriteLocation(favorite, folder.id);
    let me = await api.getMe();
    expect(me.favoriteFolders).toEqual([
      { id: folder.id, name: "Cities", position: 0 },
      { id: second.id, name: "Art", position: 1 },
    ]);
    expect(me.favoriteLocations.find((entry) => entry.id === favorite)?.folderId).toBe(folder.id);
    await api.deleteFavoriteFolder(folder.id);
    me = await api.getMe();
    expect(me.favoriteFolders).toHaveLength(1);
    expect(me.favoriteLocations.find((entry) => entry.id === favorite)?.folderId).toBeNull();
  });

  it("reorders the folders and refuses a list that is not exactly the account's folders", async () => {
    await as("demo");
    const first = (await api.createFavoriteFolder("Cities")).folder;
    const second = (await api.createFavoriteFolder("Builds")).folder;
    const third = (await api.createFavoriteFolder("Art")).folder;
    await api.reorderFavoriteFolders([third.id, first.id, second.id]);
    expect((await api.getMe()).favoriteFolders).toEqual([
      { id: third.id, name: "Art", position: 0 },
      { id: first.id, name: "Cities", position: 1 },
      { id: second.id, name: "Builds", position: 2 },
    ]);
    expect(await status(api.reorderFavoriteFolders([first.id, second.id]))).toBe(400);
    expect(await status(api.reorderFavoriteFolders([first.id, first.id, second.id]))).toBe(400);
    expect(await status(api.reorderFavoriteFolders([first.id, second.id, 999]))).toBe(400);
  });

  it("refuses a blank or long name, an unknown folder and the 21st folder", async () => {
    await as("demo");
    expect(await status(api.createFavoriteFolder("  "))).toBe(400);
    expect(await status(api.createFavoriteFolder("x".repeat(25)))).toBe(400);
    expect(await status(api.renameFavoriteFolder(999, "Name"))).toBe(404);
    expect(await status(api.moveFavoriteLocation(999, null))).toBe(404);
    for (let i = 0; i < 20; i++) await api.createFavoriteFolder(`Folder ${i}`);
    expect(await status(api.createFavoriteFolder("One more"))).toBe(403);
  });
});

/**
 * Mock server rules for the template gallery and the favourite folders
 * (server: routes/template-gallery.ts, routes/favorite-folders.ts). mock.ts
 * owns the world, sign-in and persistence, and hands this module what it
 * needs of them; the gallery rows and the folders live in that world, so
 * they are saved and reset with it.
 */
import { ApiError } from "./types";
import type { OpenplaceApi } from "./interface";
import type { FavoriteFolder, FavoriteLocation, GalleryEntry, GalleryLimits } from "./types";

export const MOCK_GALLERY_LIMITS: GalleryLimits = {
  maxEntries: 10,
  minAccountAgeHours: 24,
  minPixels: 500,
  titleMin: 3,
  titleMax: 40,
  descriptionMax: 200,
  maxTags: 5,
  tagMin: 2,
  tagMax: 16,
};
export const MOCK_MAX_FAVORITE_FOLDERS = 20;
const PAGE_SIZE = 24;
const FOLDER_NAME_MAX = 24;

const png = (base64: string) => `data:image/png;base64,${base64}`;
const SEED_IMAGES = {
  mushroom: png("iVBORw0KGgoAAAANSUhEUgAAAA4AAAALCAYAAABPhbxiAAAARklEQVR42mNgwAT/cWCcAKzgrYwKGMMAjI/LALgCXBrRDEBowqUQm0EwzZRpJNapKBrJxKiBBAP42FijhGKNuAC+xECU3wDkigveGqAt0AAAAABJRU5ErkJggg=="),
  creeper: png("iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAYAAADED76LAAAAKklEQVR42mMQflb9Hx9mIEoBAwMDGMMFkfjEKcAmgeEGmCSGaSQpwMYGAIl8f7GI/fBtAAAAAElFTkSuQmCC"),
  star: png("iVBORw0KGgoAAAANSUhEUgAAAAsAAAAJCAYAAADkZNYtAAAAL0lEQVR42mNgwAJ+3rX+z0AsIFoxSCEM45UkhInWQLQNJDkHr0JcYiiK8YUOiAMAtt6cMU7XY7cAAAAASUVORK5CYII="),
  wave: png("iVBORw0KGgoAAAANSUhEUgAAABAAAAAICAYAAADwdn+XAAAAOklEQVR42mNgoCZwmPzkPwiTJQ+TxKUIrzxMUCNgHhijK8Irjy6JroiQPAM2SXRF+OQZcEkSiyk2AADJZctZPIQp5QAAAABJRU5ErkJggg=="),
  cat: png("iVBORw0KGgoAAAANSUhEUgAAAAgAAAAJCAYAAAAPU20uAAAAQUlEQVR42mNgYGD4z4Ab/IcR/3FIQhT8r1f/jyTwH00MwsGGURQIP6uGS8DYpJkAwm/kG8AYXQFWU7D5DN0nYAAAhbVoiacGMVwAAAAASUVORK5CYII="),
};

interface MockGalleryRow {
  id: number;
  userId: number;
  title: string;
  description: string;
  tags: string[];
  /** The picture as a data URL (the mock has no image route). */
  image: string;
  width: number;
  height: number;
  gx: number;
  gy: number;
  /** Accounts whose import was counted. */
  importers: number[];
  /** Imports counted before the mock world began. */
  seedImports: number;
  createdAt: string;
  removed: boolean;
}

/** The part of a mock account these rules read and write. */
export interface GalleryUser {
  id: number;
  role: string;
  username: string;
  nickname: string | null;
  banned: boolean;
  timeoutUntil: string | null;
  favoriteLocations: FavoriteLocation[];
  /** Absent in a stored world from before folders. */
  favoriteFolders?: FavoriteFolder[];
}

/** What a mock account template gives a gallery entry. */
interface GalleryTemplateSource {
  id: number;
  image: string;
  w: number;
  h: number;
  gx: number;
  gy: number;
}

interface GalleryStore {
  gallery?: MockGalleryRow[];
  galleryNextId?: number;
  favoriteFolderNextId?: number;
}

export interface GalleryWorld {
  /** The signed-in account; throws 401 when signed out. */
  me(): GalleryUser;
  users(): GalleryUser[];
  templates(user: GalleryUser): GalleryTemplateSource[];
  /** The persisted mock world, as the bag these rules keep their rows in. */
  store(): object;
  save(): void;
  delay(): Promise<void>;
}

const fail = (status: number, error: string) => new ApiError(status, error, { error, status });
const isStaff = (role: string) => role === "moderator" || role === "admin" || role === "owner";
const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();

function seedRows(): MockGalleryRow[] {
  const at = (i: number) => ({ gx: 1_037_300 + i * 40, gy: 704_300 });
  const row = (id: number, userId: number, title: string, image: string, width: number, height: number, seedImports: number, extra: Partial<MockGalleryRow> = {}): MockGalleryRow => ({
    id,
    userId,
    title,
    description: "",
    tags: [],
    image,
    width,
    height,
    ...at(id),
    importers: [],
    seedImports,
    createdAt: daysAgo(12 - id * 2),
    removed: false,
    ...extra,
  });
  return [
    row(1, 1, "Red mushroom", SEED_IMAGES.mushroom, 14, 11, 42, { description: "A small mushroom for a forest corner.", tags: ["nature", "small"] }),
    row(2, 3, "Creeper face", SEED_IMAGES.creeper, 8, 8, 17, { tags: ["game"] }),
    row(3, 2, "Gold star", SEED_IMAGES.star, 11, 9, 5, { description: "Fits between two tiles.", tags: ["small"] }),
    row(4, 1, "Ocean wave border, repeat it sideways", SEED_IMAGES.wave, 16, 8, 0, { tags: ["border", "pattern", "sea"] }),
    row(5, 8, "Cat", SEED_IMAGES.cat, 8, 9, 3, { tags: ["animal"] }),
    row(6, 2, "Old logo", SEED_IMAGES.creeper, 8, 8, 0, { removed: true }),
  ];
}

export function createGalleryMock(
  world: GalleryWorld,
): Pick<
  OpenplaceApi,
  | "getGallery"
  | "getMyGallery"
  | "galleryImageUrl"
  | "publishGalleryTemplate"
  | "importGalleryTemplate"
  | "reportGalleryTemplate"
  | "deleteGalleryTemplate"
  | "createFavoriteFolder"
  | "renameFavoriteFolder"
  | "deleteFavoriteFolder"
  | "reorderFavoriteFolders"
  | "moveFavoriteLocation"
> {
  const store = () => world.store() as GalleryStore;
  const rows = (): MockGalleryRow[] => {
    const bag = store();
    if (!bag.gallery) {
      bag.gallery = seedRows();
      bag.galleryNextId = bag.gallery.length + 1;
    }
    return bag.gallery;
  };
  const author = (row: MockGalleryRow) => world.users().find((user) => user.id === row.userId);
  const visible = (row: MockGalleryRow) => !row.removed && author(row)?.banned === false;
  const view = (row: MockGalleryRow): GalleryEntry => {
    const user = author(row);
    return {
      id: row.id,
      title: row.title,
      description: row.description,
      tags: [...row.tags],
      author: { id: row.userId, name: user ? user.nickname || user.username : `#${row.userId}` },
      width: row.width,
      height: row.height,
      gx: row.gx,
      gy: row.gy,
      imports: row.seedImports + row.importers.length,
      imageHash: `mock-${row.id}`,
      createdAt: row.createdAt,
    };
  };
  const found = (id: number): MockGalleryRow => {
    const row = rows().find((entry) => entry.id === id);
    if (!row || !visible(row)) throw fail(404, "Gallery template not found");
    return row;
  };
  const writer = (): GalleryUser => {
    const user = world.me();
    if (user.banned || (user.timeoutUntil != null && Date.parse(user.timeoutUntil) > Date.now())) throw fail(403, "Forbidden");
    return user;
  };
  const folderName = (value: string): string => {
    const name = value.trim();
    // eslint-disable-next-line no-control-regex
    if (!name || [...name].length > FOLDER_NAME_MAX || /[\u0000-\u001f\u007f]/.test(name)) throw fail(400, "Invalid folder name");
    return name;
  };
  const folder = (user: GalleryUser, id: number): FavoriteFolder => {
    const match = (user.favoriteFolders ?? []).find((entry) => entry.id === id);
    if (!match) throw fail(404, "Favorite folder not found");
    return match;
  };

  return {
    getGallery: async (query = {}) => {
      await world.delay();
      const q = (query.q ?? "").trim().toLowerCase();
      if ([...q].length > 40) throw fail(400, "Invalid search");
      const popular = query.sort === "popular";
      const matches = rows()
        .filter(visible)
        .map(view)
        .filter((entry) => !q || [entry.title, entry.author.name, ...entry.tags].some((text) => text.toLowerCase().includes(q)))
        .sort((a, b) => (popular ? b.imports - a.imports : 0) || b.id - a.id);
      const offset = popular ? (query.offset ?? 0) : 0;
      const from = popular ? matches.slice(offset) : matches.filter((entry) => query.before == null || entry.id < query.before);
      const entries = from.slice(0, PAGE_SIZE);
      const more = from.length > PAGE_SIZE;
      return {
        entries,
        nextBefore: !popular && more ? entries[entries.length - 1]!.id : null,
        nextOffset: popular && more ? offset + PAGE_SIZE : null,
        limits: { ...MOCK_GALLERY_LIMITS },
      };
    },

    getMyGallery: async () => {
      await world.delay();
      const user = world.me();
      return {
        entries: rows()
          .filter((row) => row.userId === user.id)
          .sort((a, b) => b.id - a.id)
          .map((row) => ({ ...view(row), removed: row.removed })),
        limits: { ...MOCK_GALLERY_LIMITS },
      };
    },

    // One picture serves as both sizes: the seed pictures are tiny.
    galleryImageUrl: (entry) => rows().find((row) => row.id === entry.id)?.image ?? "",

    publishGalleryTemplate: async (req) => {
      await world.delay();
      const user = writer();
      const title = req.title.trim().replace(/\s+/g, " ");
      const description = (req.description ?? "").trim().replace(/\s+/g, " ");
      const tags = [...new Set((req.tags ?? []).map((tag) => tag.trim().replace(/^#/, "").toLowerCase()).filter(Boolean))];
      const limits = MOCK_GALLERY_LIMITS;
      if ([...title].length < limits.titleMin || [...title].length > limits.titleMax) throw fail(400, "Invalid title");
      if ([...description].length > limits.descriptionMax) throw fail(400, "Invalid description");
      if (tags.length > limits.maxTags || tags.some((tag) => [...tag].length < limits.tagMin || [...tag].length > limits.tagMax || !/^[\p{L}\p{N}-]+$/u.test(tag))) {
        throw fail(400, "Invalid tags");
      }
      const template = world.templates(user).find((entry) => entry.id === req.templateId);
      if (!template) throw fail(404, "Template not found");
      if (rows().filter((row) => row.userId === user.id && !row.removed).length >= limits.maxEntries) {
        throw fail(409, `Gallery limit reached (max ${limits.maxEntries})`);
      }
      const bag = store();
      const row: MockGalleryRow = {
        id: bag.galleryNextId!++,
        userId: user.id,
        title,
        description,
        tags,
        image: template.image,
        width: template.w,
        height: template.h,
        gx: template.gx,
        gy: template.gy,
        importers: [],
        seedImports: 0,
        createdAt: new Date().toISOString(),
        removed: false,
      };
      rows().push(row);
      world.save();
      return { entry: view(row) };
    },

    importGalleryTemplate: async (id) => {
      await world.delay();
      const user = world.me();
      const row = found(id);
      const counted = row.userId !== user.id && !row.importers.includes(user.id);
      if (counted) {
        row.importers.push(user.id);
        world.save();
      }
      return { imports: row.seedImports + row.importers.length, counted };
    },

    reportGalleryTemplate: async (id) => {
      await world.delay();
      const user = writer();
      if (found(id).userId === user.id) throw fail(400, "You cannot report your own template");
      return { success: true };
    },

    deleteGalleryTemplate: async (id) => {
      await world.delay();
      const user = world.me();
      const row = rows().find((entry) => entry.id === id);
      if (!row) throw fail(404, "Gallery template not found");
      if (row.userId === user.id) {
        store().gallery = rows().filter((entry) => entry !== row);
      } else if (isStaff(user.role) && !row.removed) {
        row.removed = true;
      } else {
        throw fail(403, "Forbidden");
      }
      world.save();
      return { success: true };
    },

    createFavoriteFolder: async (name) => {
      await world.delay();
      const user = world.me();
      const clean = folderName(name);
      const folders = (user.favoriteFolders ??= []);
      if (folders.length >= MOCK_MAX_FAVORITE_FOLDERS) throw fail(403, "Maximum favorite folders reached");
      const bag = store();
      bag.favoriteFolderNextId ??= 1;
      const created: FavoriteFolder = { id: bag.favoriteFolderNextId++, name: clean, position: folders.reduce((max, entry) => Math.max(max, entry.position + 1), 0) };
      folders.push(created);
      world.save();
      return { success: true, folder: { ...created } };
    },

    renameFavoriteFolder: async (id, name) => {
      await world.delay();
      const user = world.me();
      const clean = folderName(name);
      folder(user, id).name = clean;
      world.save();
      return { success: true };
    },

    deleteFavoriteFolder: async (id) => {
      await world.delay();
      const user = world.me();
      folder(user, id);
      user.favoriteFolders = (user.favoriteFolders ?? []).filter((entry) => entry.id !== id);
      for (const favorite of user.favoriteLocations) if (favorite.folderId === id) favorite.folderId = null;
      world.save();
      return { success: true };
    },

    reorderFavoriteFolders: async (ids) => {
      await world.delay();
      const user = world.me();
      const folders = user.favoriteFolders ?? [];
      const valid = ids.every((id) => Number.isInteger(id) && id > 0) && new Set(ids).size === ids.length;
      if (!valid || ids.length !== folders.length || ids.some((id) => !folders.some((entry) => entry.id === id))) {
        throw fail(400, "Invalid folder order");
      }
      for (const entry of folders) entry.position = ids.indexOf(entry.id);
      world.save();
      return { success: true };
    },

    moveFavoriteLocation: async (id, folderId) => {
      await world.delay();
      const user = world.me();
      const favorite = user.favoriteLocations.find((entry) => entry.id === id);
      if (!favorite) throw fail(404, "Favorite location not found");
      if (folderId != null) folder(user, folderId);
      favorite.folderId = folderId;
      world.save();
      return { success: true };
    },
  };
}

/** The folder fields of GET /me. */
export function favoriteFolderFields(user: GalleryUser): { favoriteFolders: FavoriteFolder[]; maxFavoriteFolders: number } {
  return {
    favoriteFolders: [...(user.favoriteFolders ?? [])].sort((a, b) => a.position - b.position).map((entry) => ({ ...entry })),
    maxFavoriteFolders: MOCK_MAX_FAVORITE_FOLDERS,
  };
}

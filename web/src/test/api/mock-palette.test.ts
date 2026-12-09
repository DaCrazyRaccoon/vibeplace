/**
 * The palette in the mock adapter (server routes/palette.ts, routes/store.ts
 * and utils/colors.ts checkColorUnlocked): the owner adds and changes
 * colours, players buy premium ones at their own price and paint only what
 * they own. Seeded accounts: 1 admin (every bitmap colour), 2 demo (25,000
 * droplets, owns 32, 33 and 45), 10 newbie (1,000 droplets), 11 owner.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { createMockClient, resetMockDB } from "@/api/mock";
import type { OpenplaceApi } from "@/api/interface";
import { ApiError, PRODUCT_PAID_COLOR, type PaletteColorInput } from "@/api/types";

let api: OpenplaceApi;

beforeEach(() => {
  resetMockDB();
  api = createMockClient();
});

async function signIn(username: string) {
  await api.logout();
  await api.login({ username, password: "any-password" });
}

async function expectError(promise: Promise<unknown>, status: number, message?: string) {
  let error: unknown;
  try {
    await promise;
  } catch (caught) {
    error = caught;
  }
  expect(error).toBeInstanceOf(ApiError);
  expect((error as ApiError).status).toBe(status);
  if (message !== undefined) expect((error as ApiError).message).toBe(message);
}

const MINT: PaletteColorInput = { name: "Mint", hex: "#AAFFCC", paid: false, price: 0 };
const ROSE: PaletteColorInput = { name: "Rose", hex: "#FF0077", paid: true, price: 750 };

/** Signs in as the owner, adds the colours, and returns their ids. */
async function ownerAdds(...colors: PaletteColorInput[]): Promise<number[]> {
  await signIn("owner");
  const ids: number[] = [];
  for (const color of colors) ids.push((await api.addPaletteColor(color)).color.id);
  return ids;
}

let nextX = 0;
const paintOne = (colorId: number) => api.paint("s0", 1024, 1024, { colors: [colorId], coords: [nextX++, 500] });
const buy = (variant: number) => api.purchase({ product: { id: PRODUCT_PAID_COLOR, variant } });
const colorOf = async (id: number) => (await api.getPalette()).colors[id - 1];

describe("mock: getPalette", () => {
  it("lists the 63 built-in colours, ids 1..63, with 32..63 premium at 2000 droplets", async () => {
    const { colors, version } = await api.getPalette();
    expect(typeof version).toBe("number");
    expect(colors.map((c) => c.id)).toEqual(Array.from({ length: 63 }, (_, i) => i + 1));
    for (const color of colors) {
      expect(color.custom).toBe(false);
      expect(color.enabled).toBe(true);
      expect(color.paid).toBe(color.id >= 32);
      expect(color.price).toBe(color.id >= 32 ? 2000 : 0);
      expect(color.hex).toMatch(/^#[0-9A-F]{6}$/);
    }
    expect(colors[0]).toEqual({ id: 1, name: "Black", hex: "#000000", paid: false, price: 0, enabled: true, custom: false });
  });

  it("answers signed out", async () => {
    await api.logout();
    expect((await api.getPalette()).colors).toHaveLength(63);
  });

  it("the version changes when a colour is added or changed", async () => {
    const before = (await api.getPalette()).version;
    await ownerAdds(MINT);
    const added = (await api.getPalette()).version;
    expect(added).not.toBe(before);
    await api.updatePaletteColor(64, { paid: true, price: 10 });
    expect((await api.getPalette()).version).not.toBe(added);
  });

  it("hands out copies: changing the answer does not change the palette", async () => {
    const first = await api.getPalette();
    first.colors[0].name = "Changed";
    first.colors.pop();
    const second = await api.getPalette();
    expect(second.colors).toHaveLength(63);
    expect(second.colors[0].name).toBe("Black");
  });

  it("a fresh mock world has the built-in colours again", async () => {
    await ownerAdds(MINT);
    expect((await api.getPalette()).colors).toHaveLength(64);
    resetMockDB();
    expect((await api.getPalette()).colors).toHaveLength(63);
  });
});

describe("mock: addPaletteColor", () => {
  it("the owner gets id 64, then 65, custom and enabled", async () => {
    await signIn("owner");
    expect(await api.addPaletteColor(MINT)).toEqual({
      color: { id: 64, name: "Mint", hex: "#AAFFCC", paid: false, price: 0, enabled: true, custom: true },
    });
    expect(await api.addPaletteColor(ROSE)).toEqual({
      color: { id: 65, name: "Rose", hex: "#FF0077", paid: true, price: 750, enabled: true, custom: true },
    });
    const { colors } = await api.getPalette();
    expect(colors).toHaveLength(65);
    expect(colors.slice(63).map((c) => c.id)).toEqual([64, 65]);
  });

  it("trims the name and stores the hex value in upper case", async () => {
    await signIn("owner");
    const { color } = await api.addPaletteColor({ name: "  Mint  ", hex: "#aaffcc", paid: false, price: 0 });
    expect(color.name).toBe("Mint");
    expect(color.hex).toBe("#AAFFCC");
  });

  it.each(["admin", "moderator", "demo"])("%s gets 403 and the palette stays", async (username) => {
    await signIn(username);
    await expectError(api.addPaletteColor(MINT), 403);
    expect((await api.getPalette()).colors).toHaveLength(63);
  });

  it("signed out gets 401", async () => {
    await api.logout();
    await expectError(api.addPaletteColor(MINT), 401);
  });

  it.each<[string, Partial<PaletteColorInput>, string]>([
    ["an empty name", { name: "   " }, "The name must be 1 to 32 characters"],
    ["a name of 33 characters", { name: "x".repeat(33) }, "The name must be 1 to 32 characters"],
    ["a hex value without #", { hex: "AAFFCC" }, "The colour must be a hex value like #1A2B3C"],
    ["a short hex value", { hex: "#AFC" }, "The colour must be a hex value like #1A2B3C"],
    ["a hex value with other letters", { hex: "#GGHHII" }, "The colour must be a hex value like #1A2B3C"],
    ["a premium colour with price 0", { paid: true, price: 0 }, "A premium colour needs a price of at least 1 droplet"],
    ["a negative price", { paid: true, price: -1 }, "The price must be a whole number from 0 to 1,000,000"],
    ["a fractional price", { paid: true, price: 1.5 }, "The price must be a whole number from 0 to 1,000,000"],
    ["a price above 1,000,000", { paid: true, price: 1_000_001 }, "The price must be a whole number from 0 to 1,000,000"],
  ])("refuses %s with 400", async (_what, change, message) => {
    await signIn("owner");
    await expectError(api.addPaletteColor({ ...MINT, ...change }), 400, message);
    expect((await api.getPalette()).colors).toHaveLength(63);
  });

  it("accepts a name of 32 characters and a price of 1,000,000", async () => {
    await signIn("owner");
    const { color } = await api.addPaletteColor({ name: "x".repeat(32), hex: "#010203", paid: true, price: 1_000_000 });
    expect(color).toMatchObject({ id: 64, price: 1_000_000 });
  });

  it("refuses a colour value that is in the palette already with 409, whatever its case", async () => {
    await signIn("owner");
    await expectError(api.addPaletteColor({ ...MINT, hex: "#ED1C24" }), 409, "This colour is in the palette already");
    await api.addPaletteColor(MINT);
    await expectError(api.addPaletteColor({ ...MINT, name: "Mint again", hex: "#aaffcc" }), 409, "This colour is in the palette already");
    expect((await api.getPalette()).colors).toHaveLength(64);
  });

  it("refuses the 256th colour with 409: the palette holds 255", async () => {
    await signIn("owner");
    for (let id = 64; id <= 255; id++) {
      await api.addPaletteColor({ name: `C${id}`, hex: `#0001${id.toString(16).padStart(2, "0")}`, paid: false, price: 0 });
    }
    expect((await api.getPalette()).colors).toHaveLength(255);
    await expectError(api.addPaletteColor({ ...MINT }), 409, "The palette is full");
  });
});

describe("mock: updatePaletteColor", () => {
  it.each(["admin", "moderator", "demo"])("%s gets 403", async (username) => {
    await signIn(username);
    await expectError(api.updatePaletteColor(32, { paid: false }), 403);
    expect((await colorOf(32)).paid).toBe(true);
  });

  it("a built-in colour keeps its colour value and cannot be retired (400)", async () => {
    await signIn("owner");
    const message = "A built-in colour keeps its colour value and cannot be retired";
    await expectError(api.updatePaletteColor(7, { hex: "#010203" }), 400, message);
    await expectError(api.updatePaletteColor(7, { enabled: false }), 400, message);
    await expectError(api.updatePaletteColor(7, { name: "Renamed", enabled: true }), 400, message);
    expect(await colorOf(7)).toMatchObject({ name: "Red", hex: "#ED1C24", enabled: true });
  });

  it.each([0, 64, 999, -1, 1.5])("an unknown id (%s) gets 404", async (id) => {
    await signIn("owner");
    await expectError(api.updatePaletteColor(id, { name: "Nope" }), 404, "Colour not found");
  });

  it("a built-in colour can be renamed, made premium with a price, repriced and made free again", async () => {
    await signIn("owner");
    expect((await api.updatePaletteColor(5, { name: "Snow" })).color).toMatchObject({ id: 5, name: "Snow", paid: false });
    expect((await api.updatePaletteColor(5, { paid: true, price: 300 })).color).toMatchObject({ paid: true, price: 300 });
    expect((await api.updatePaletteColor(33, { price: 1234 })).color).toMatchObject({ id: 33, paid: true, price: 1234 });
    expect((await api.updatePaletteColor(40, { paid: false })).color).toMatchObject({ id: 40, paid: false });
    const { colors } = await api.getPalette();
    expect(colors[4]).toEqual({ id: 5, name: "Snow", hex: "#FFFFFF", paid: true, price: 300, enabled: true, custom: false });
    expect(colors[32].price).toBe(1234);
    expect(colors[39].paid).toBe(false);
    expect(colors).toHaveLength(63);
  });

  it("a free colour cannot become premium without a price (400)", async () => {
    await signIn("owner");
    await expectError(api.updatePaletteColor(5, { paid: true }), 400, "A premium colour needs a price of at least 1 droplet");
    await expectError(api.updatePaletteColor(32, { price: 0 }), 400, "A premium colour needs a price of at least 1 droplet");
    expect((await colorOf(5)).paid).toBe(false);
    expect((await colorOf(32)).price).toBe(2000);
  });

  it("refuses a bad name, hex value or price with 400", async () => {
    const [mint] = await ownerAdds(MINT);
    await expectError(api.updatePaletteColor(mint, { name: " " }), 400);
    await expectError(api.updatePaletteColor(mint, { hex: "nope" }), 400);
    await expectError(api.updatePaletteColor(mint, { price: 2.5 }), 400);
    expect(await colorOf(mint)).toMatchObject({ name: "Mint", hex: "#AAFFCC", price: 0 });
  });

  it("a custom colour takes a new name, colour value, premium flag and price", async () => {
    const [mint] = await ownerAdds(MINT);
    const { color } = await api.updatePaletteColor(mint, { name: " Sea ", hex: "#00aabb", paid: true, price: 90 });
    expect(color).toEqual({ id: 64, name: "Sea", hex: "#00AABB", paid: true, price: 90, enabled: true, custom: true });
    expect(await colorOf(mint)).toEqual(color);
  });

  it("a custom colour can be retired and brought back", async () => {
    const [mint] = await ownerAdds(MINT);
    expect((await api.updatePaletteColor(mint, { enabled: false })).color.enabled).toBe(false);
    expect((await colorOf(mint)).enabled).toBe(false);
    expect((await api.getPalette()).colors).toHaveLength(64);
    expect((await api.updatePaletteColor(mint, { enabled: true })).color.enabled).toBe(true);
  });

  it("a colour value another colour has is refused with 409", async () => {
    const [mint, rose] = await ownerAdds(MINT, ROSE);
    await expectError(api.updatePaletteColor(mint, { hex: "#ff0077" }), 409, "This colour is in the palette already");
    await expectError(api.updatePaletteColor(rose, { hex: "#000000" }), 409, "This colour is in the palette already");
    expect((await colorOf(mint)).hex).toBe("#AAFFCC");
  });

  it("the colour value can change until a pixel uses the colour, then it is refused with 409", async () => {
    const [mint] = await ownerAdds(MINT);
    expect((await api.updatePaletteColor(mint, { hex: "#AAFFCD" })).color.hex).toBe("#AAFFCD");
    await paintOne(mint);
    await expectError(
      api.updatePaletteColor(mint, { hex: "#AAFFCE" }),
      409,
      "This colour is on the canvas already, its value can no longer change",
    );
    expect((await colorOf(mint)).hex).toBe("#AAFFCD");
  });

  it("a colour on the canvas still takes its own colour value again, a new name, a price and retirement", async () => {
    const [mint] = await ownerAdds(MINT);
    await paintOne(mint);
    const { color } = await api.updatePaletteColor(mint, { hex: "#aaffcc", name: "Sea", paid: true, price: 5, enabled: false });
    expect(color).toEqual({ id: 64, name: "Sea", hex: "#AAFFCC", paid: true, price: 5, enabled: false, custom: true });
  });

  it("an empty change answers with the colour as it is", async () => {
    await signIn("owner");
    expect((await api.updatePaletteColor(32, {})).color).toEqual(await colorOf(32));
  });
});

describe("mock: buying a premium colour", () => {
  it("a custom premium colour costs its own price and lands in ownedColors of /me", async () => {
    const [rose] = await ownerAdds(ROSE);
    await signIn("demo");
    const before = await api.getMe();
    expect(before.ownedColors).toEqual([]);
    expect(await buy(rose)).toEqual({ success: true });
    const after = await api.getMe();
    expect(after.droplets).toBe(before.droplets - 750);
    expect(after.ownedColors).toEqual([rose]);
    expect(after.extraColorsBitmap).toBe(before.extraColorsBitmap);
  });

  it("a second purchase of the same colour gets 409 and costs nothing", async () => {
    const [rose] = await ownerAdds(ROSE);
    await signIn("demo");
    await buy(rose);
    const droplets = (await api.getMe()).droplets;
    await expectError(buy(rose), 409, "Already owned");
    const me = await api.getMe();
    expect(me.droplets).toBe(droplets);
    expect(me.ownedColors).toEqual([rose]);
  });

  it("ownedColors is sorted by id", async () => {
    const [mint, rose] = await ownerAdds({ ...MINT, paid: true, price: 10 }, ROSE);
    await signIn("demo");
    await buy(rose);
    await buy(mint);
    expect((await api.getMe()).ownedColors).toEqual([mint, rose]);
  });

  it("a built-in colour 32..63 costs the price the owner set and sets its bitmap bit, not ownedColors", async () => {
    await signIn("owner");
    await api.updatePaletteColor(34, { price: 1234 });
    await signIn("demo");
    const before = await api.getMe();
    await buy(34);
    const after = await api.getMe();
    expect(after.droplets).toBe(before.droplets - 1234);
    expect(after.extraColorsBitmap).toBe(before.extraColorsBitmap | (1 << 2));
    expect(after.ownedColors).toEqual([]);
    await expectError(buy(34), 409);
  });

  it("an untouched built-in premium colour still costs 2000", async () => {
    await signIn("demo");
    const before = (await api.getMe()).droplets;
    await buy(35);
    expect((await api.getMe()).droplets).toBe(before - 2000);
  });

  it("a built-in free colour made premium is bought into ownedColors", async () => {
    await signIn("owner");
    await api.updatePaletteColor(5, { paid: true, price: 300 });
    await signIn("demo");
    const before = await api.getMe();
    await buy(5);
    const after = await api.getMe();
    expect(after.droplets).toBe(before.droplets - 300);
    expect(after.ownedColors).toEqual([5]);
    expect(after.extraColorsBitmap).toBe(before.extraColorsBitmap);
  });

  it("refuses with 403 when the droplets do not cover the colour's own price", async () => {
    const [rose, gold] = await ownerAdds(ROSE, { name: "Gold leaf", hex: "#D4AF37", paid: true, price: 1001 });
    await signIn("newbie");
    await expectError(buy(gold), 403);
    expect((await api.getMe()).ownedColors).toEqual([]);
    await buy(rose);
    expect((await api.getMe()).droplets).toBe(250);
  });

  it("a free colour, an unknown colour and the eraser are not for sale (400)", async () => {
    const [mint] = await ownerAdds(MINT);
    await signIn("demo");
    const before = (await api.getMe()).droplets;
    await expectError(buy(mint), 400);
    await expectError(buy(7), 400);
    await expectError(buy(65), 400);
    await expectError(buy(0), 400);
    expect((await api.getMe()).droplets).toBe(before);
  });

  it("a retired colour cannot be bought (400)", async () => {
    const [rose] = await ownerAdds(ROSE);
    await api.updatePaletteColor(rose, { enabled: false });
    await signIn("demo");
    const before = (await api.getMe()).droplets;
    await expectError(buy(rose), 400);
    const me = await api.getMe();
    expect(me.droplets).toBe(before);
    expect(me.ownedColors).toEqual([]);
  });
});

describe("mock: painting with custom colours", () => {
  it("a free custom colour paints for everyone", async () => {
    const [mint] = await ownerAdds(MINT);
    await signIn("demo");
    expect(await paintOne(mint)).toEqual({ painted: 1 });
  });

  it("a custom premium colour is refused with 403 before the purchase and paints after it", async () => {
    const [rose] = await ownerAdds(ROSE);
    await signIn("demo");
    await expectError(paintOne(rose), 403, "attempted to paint with a colour that was not purchased.");
    await buy(rose);
    expect(await paintOne(rose)).toEqual({ painted: 1 });
  });

  it("a full bitmap does not unlock a custom premium colour", async () => {
    const [rose] = await ownerAdds(ROSE);
    await signIn("admin");
    expect((await api.getMe()).extraColorsBitmap >>> 0).toBe(0xffffffff);
    await expectError(paintOne(rose), 403);
  });

  it("a built-in free colour made premium is refused until it is bought, even with a full bitmap", async () => {
    await signIn("owner");
    await api.updatePaletteColor(5, { paid: true, price: 300 });
    await signIn("admin");
    await expectError(paintOne(5), 403);
    await buy(5);
    expect(await paintOne(5)).toEqual({ painted: 1 });
  });

  it("a built-in premium colour made free paints without its bitmap bit", async () => {
    await signIn("demo");
    await expectError(paintOne(40), 403);
    await signIn("owner");
    await api.updatePaletteColor(40, { paid: false });
    await signIn("demo");
    expect(await paintOne(40)).toEqual({ painted: 1 });
  });

  it("a retired colour cannot be painted, free or owned", async () => {
    const [mint, rose] = await ownerAdds(MINT, ROSE);
    await signIn("demo");
    await buy(rose);
    await signIn("owner");
    await api.updatePaletteColor(mint, { enabled: false });
    await api.updatePaletteColor(rose, { enabled: false });
    await signIn("demo");
    await expectError(paintOne(mint), 403);
    await expectError(paintOne(rose), 403);
    await signIn("owner");
    await api.updatePaletteColor(rose, { enabled: true });
    await signIn("demo");
    expect(await paintOne(rose)).toEqual({ painted: 1 });
  });

  it("a colour id past the end of the palette is a bad request (400)", async () => {
    await ownerAdds(MINT);
    await signIn("demo");
    await expectError(paintOne(65), 400);
  });

  it("one refused colour refuses the whole request", async () => {
    const [rose] = await ownerAdds(ROSE);
    await signIn("demo");
    await expectError(api.paint("s0", 1024, 1024, { colors: [7, rose], coords: [900, 900, 901, 900] }), 403);
    expect(await api.getPixelInfo("s0", 1024, 1024, 900, 900)).toMatchObject({ paintedBy: { id: 0 } });
  });
});

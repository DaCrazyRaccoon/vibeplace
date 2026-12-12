import { App } from "@tinyhttp/app";
import { WplaceBitMap } from "../utils/bitmap.js";
import { authMiddleware } from "../middleware/auth.js";
import { prisma } from "../config/database.js";
import { accountCooldownMs } from "../config/cooldown.js";
import { calculateChargeRecharge } from "../utils/charges.js";
import { AuthenticatedRequest } from "../types/index.js";
import { Prisma, User } from "@prisma/client";
import { effectiveCooldownMs } from "../services/game-event.js";
import { isFormLinked } from "../services/link.js";
import { liveStreakDays } from "../services/streak.js";
import { COLOR_PALETTE, colorUsesBitmap } from "../utils/colors.js";

const STORE_ITEMS = {
	70: { name: "+5 Max. Charges", price: 500, type: "charges" },
	80: { name: "+30 Paint Charges", price: 500, type: "paint" },
	// The price of a colour is its own (utils/colors.ts); this one is the default.
	100: { name: "Unlock Paid Colors", price: 2000, type: "color" },
	110: { name: "Unlock Flag", price: 20_000, type: "flag" }
};

export default function (app: App) {
	app.post("/purchase", authMiddleware, async (req: AuthenticatedRequest, res) => {
		try {
			const { product } = req.body ?? {};

			if (!product || !product.id) {
				return res.status(400)
					.json({ error: "Bad Request", status: 400 });
			}

			// Validate product.id is a valid number
			const productId = Number(product.id);
			if (!Number.isInteger(productId) || productId <= 0) {
				console.warn(`[${new Date()
					.toISOString()}] Invalid product ID from ${req.ip}:`, product.id);
				return res.status(400)
					.json({ error: "Bad Request", status: 400 });
			}

			const item = STORE_ITEMS[productId as keyof typeof STORE_ITEMS];
			if (!item) {
				console.warn(`[${new Date()
					.toISOString()}] Unknown product ID from ${req.ip}:`, productId);
				return res.status(400)
					.json({ error: "Invalid item", status: 400 });
			}

			const requestedAmount = product.amount ?? 1;

			// Strict validation for amount
			if (typeof requestedAmount !== "number" ||
				!Number.isFinite(requestedAmount) ||
				!Number.isInteger(requestedAmount) ||
				requestedAmount < 1) {
				console.warn(`[${new Date()
					.toISOString()}] Invalid purchase amount from ${req.ip}:`, requestedAmount);
				return res.status(400)
					.json({ error: "Bad Request", status: 400 });
			}

			// A colour or a flag is one unlock: the amount is always 1 (audit
			// B-18, owner decision Q8l). Amount 2 charged twice for one flag.
			const unlock = item.type === "color" || item.type === "flag";
			const amount = unlock ? 1 : requestedAmount;
			let totalCost = item.price * amount;

			// Colour and flag purchases need a valid variant (audit BUG-26): a
			// missing variant used to charge the droplets and unlock nothing.
			let variant = 0;
			if (unlock) {
				const [min, max] = item.type === "color" ? [1, Number.MAX_SAFE_INTEGER] : [1, 251];
				variant = Number(product.variant);
				if (product.variant === undefined || product.variant === null || !Number.isInteger(variant) || variant < min || variant > max) {
					console.warn(`[${new Date()
						.toISOString()}] Invalid ${item.type} variant from ${req.ip}:`, product.variant);
					return res.status(400)
						.json({ error: "Bad Request", status: 400 });
				}
			}

			// A colour is bought at its own price, and only while it is a known,
			// enabled premium colour of the live palette.
			if (item.type === "color") {
				const color = COLOR_PALETTE[variant];
				let refusal: string | null = null;
				if (!color) refusal = "Unknown colour";
				else if (!color.enabled) refusal = "This colour is no longer available";
				else if (!color.paid) refusal = "This colour is free and needs no purchase";
				if (!color || refusal) {
					return res.status(400)
						.json({ error: refusal, status: 400 });
				}
				totalCost = color.price;
			}

			// The read, the balance check and the write run under one row lock
			// (audit D25/BUG-4): two concurrent purchases used to both pass the
			// check and both write the same stale balance.
			const outcome = await prisma.$transaction(async (tx) => {
				await tx.$queryRaw(Prisma.sql`SELECT id FROM User WHERE id = ${req.user!.id} LIMIT 1 FOR UPDATE`);
				const user = await tx.user.findUnique({
					where: { id: req.user!.id }
				});
				if (!user) {
					return "unauthorized";
				}
				// An owned colour or flag is refused before the balance check and
				// charges nothing (audit B-18, owner decision Q8l): a double click
				// used to pay twice for one unlock.
				// A premium colour of 32 to 63 is a bit of the bitmap; any other is a row of UserColor.
				const colorMask = item.type === "color" && colorUsesBitmap(variant) ? 1 << (variant - 32) : 0;
				const colorRow = item.type === "color" && !colorUsesBitmap(variant);
				if (colorRow && await tx.userColor.findUnique({ where: { userId_colorId: { userId: user.id, colorId: variant } }, select: { colorId: true } })) {
					return "owned";
				}
				const flagsBitmap = item.type === "flag"
					? (user.flagsBitmap
							? WplaceBitMap.fromBase64(Buffer.from(user.flagsBitmap)
								.toString("base64"))
							: new WplaceBitMap())
					: null;
				if ((colorMask !== 0 && (user.extraColorsBitmap & colorMask) !== 0) || flagsBitmap?.get(variant)) {
					return "owned";
				}
				if (user.droplets < totalCost) {
					return "forbidden";
				}

				const updateData: Partial<User> = {
					droplets: user.droplets - totalCost
				};

				switch (item.type) {
				case "charges":
					updateData.maxCharges = user.maxCharges + (5 * amount);
					break;

				case "paint": {
					// The recharge the player sees (audit B-17): a lower-cooldown
					// event recharges faster, and the plain cooldown here threw
					// those charges away.
					const currentCharges = calculateChargeRecharge(
						user.currentCharges,
						user.maxCharges,
						user.chargesLastUpdatedAt || new Date(),
						await effectiveCooldownMs(prisma, accountCooldownMs(user.chargesCooldownMs, user.emailVerified || await isFormLinked(tx, user.id), user.discordUserId != null, await liveStreakDays(tx, user.id))),
						user
					);
					updateData.currentCharges = currentCharges + (30 * amount);
					updateData.chargesLastUpdatedAt = new Date();
					break;
				}

				case "color":
					if (colorRow) {
						await tx.userColor.create({ data: { userId: user.id, colorId: variant } });
					} else {
						updateData.extraColorsBitmap = user.extraColorsBitmap | colorMask;
					}
					break;

				case "flag":
					flagsBitmap!.set(variant, true);
					updateData.flagsBitmap = Buffer.from(flagsBitmap!.toBase64(), "base64");
					break;
				}

				await tx.user.update({
					where: { id: req.user!.id },
					data: updateData
				});
				return "ok";
			}, {
				timeout: 10_000,
				isolationLevel: "ReadCommitted"
			});

			if (outcome === "unauthorized") {
				return res.status(401)
					.json({ error: "Unauthorized", status: 401 });
			}
			if (outcome === "forbidden") {
				return res.status(403)
					.json({ error: "Forbidden", status: 403 });
			}
			if (outcome === "owned") {
				return res.status(409)
					.json({ error: "Already owned", status: 409 });
			}

			return res.json({ success: true });
		} catch (error) {
			// An unexpected failure is a server error, not "Forbidden" (audit BUG-34j).
			console.error("Error purchasing item:", error);
			return res.status(500)
				.json({ error: "Internal Server Error", status: 500 });
		}
	});

	app.post("/flag/equip/:id", authMiddleware, async (req: AuthenticatedRequest, res) => {
		try {
			const flagId = Number.parseInt(req.params["id"] as string);

			if (Number.isNaN(flagId) || flagId < 0 || flagId > 251) {
				return res.status(400)
					.json({ error: "Bad Request", status: 400 });
			}

			const user = await prisma.user.findUnique({
				where: { id: req.user!.id }
			});

			if (!user) {
				return res.status(401)
					.json({ error: "Unauthorized", status: 401 });
			}

			// Handle unequip (flagId = 0)
			// idk why first flag frontend only set flagId = 0
			if (flagId === 0) {
				if (user.equippedFlag && user.equippedFlag > 0) {
					await prisma.user.update({
						where: { id: req.user!.id },
						data: { equippedFlag: 0 }
					});
					return res.json({ success: true });
				} else {
					return res.status(403)
						.json({ error: "Forbidden", status: 403 });
				}
			}

			// Handle equip (flagId > 0)
			const flagsBitmap = user.flagsBitmap
				? WplaceBitMap.fromBase64(Buffer.from(user.flagsBitmap)
					.toString("base64"))
				: new WplaceBitMap();

			if (!flagsBitmap.get(flagId)) {
				return res.status(403)
					.json({ error: "Forbidden", status: 403 });
			}

			// Equip the flag
			await prisma.user.update({
				where: { id: req.user!.id },
				data: { equippedFlag: flagId }
			});

			return res.json({ success: true });
		} catch (error) {
			console.error("Error equipping flag:", error);
			return res.status(500)
				.json({ error: "Internal Server Error", status: 500 });
		}
	});
}


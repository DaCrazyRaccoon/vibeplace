import { App } from "@tinyhttp/app";
import { Prisma } from "@prisma/client";
import { prisma } from "../config/database.js";
import { authMiddleware } from "../middleware/auth.js";
import { AuthenticatedRequest } from "../types/index.js";
import { maxFavoriteLocationsFor } from "../services/user.js";
import favoriteFolders from "./favorite-folders.js";

export default function (app: App) {
	// Folders, and moving a favourite into one.
	favoriteFolders(app);

	app.post("/favorite-location", authMiddleware, async (req: AuthenticatedRequest, res) => {
		try {
			const { latitude, longitude } = req.body ?? {};

			// Finite, in-range coordinates only (audit B2-29).
			if (
				typeof latitude !== "number" || typeof longitude !== "number" ||
				!Number.isFinite(latitude) || !Number.isFinite(longitude) ||
				latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180
			) {
				return res.status(400)
					.json({ error: "Invalid coordinates", status: 400 });
			}
			// Same normalisation as /favorite-location/rename.
			const name = typeof req.body?.name === "string"
				? req.body.name.trim()
					.slice(0, 64)
				: "";

			// Count and insert under the user's row lock (audit B-22): parallel
			// requests all passed the count and went past the cap together.
			const userId = req.user!.id;
			const outcome = await prisma.$transaction(async (tx) => {
				const [user] = await tx.$queryRaw<{ pixelsPainted: number }[]>(
					Prisma.sql`SELECT pixelsPainted FROM User WHERE id = ${userId} LIMIT 1 FOR UPDATE`
				);
				if (!user) return "not-found" as const;
				const count = await tx.favoriteLocation.count({ where: { userId } });
				if (count >= maxFavoriteLocationsFor(user.pixelsPainted)) return "full" as const;
				return tx.favoriteLocation.create({
					data: {
						userId,
						latitude,
						longitude,
						name
					}
				});
			}, { isolationLevel: "ReadCommitted" });

			if (outcome === "not-found") {
				return res.status(404)
					.json({ error: "User not found", status: 404 });
			}

			if (outcome === "full") {
				return res.status(403)
					.json({ error: "Maximum favorite locations reached", status: 403 });
			}

			return res.json({
				id: outcome.id,
				success: true
			});
		} catch (error) {
			console.error("Error adding favorite location:", error);
			return res.status(500)
				.json({ error: "Internal Server Error", status: 500 });
		}
	});

	app.post("/favorite-location/rename", authMiddleware, async (req: AuthenticatedRequest, res) => {
		try {
			const locationId = Number.parseInt(req.body?.id);
			const name = typeof req.body?.name === "string"
				? req.body.name.trim()
					.slice(0, 64)
				: "";

			if (Number.isNaN(locationId)) {
				return res.status(400)
					.json({ error: "Invalid location ID", status: 400 });
			}

			const updated = await prisma.favoriteLocation.updateMany({
				where: {
					id: locationId,
					userId: req.user!.id
				},
				data: { name }
			});

			if (updated.count === 0) {
				return res.status(404)
					.json({ error: "Favorite location not found", status: 404 });
			}

			return res.json({ success: true, name });
		} catch (error) {
			console.error("Error renaming favorite location:", error);
			return res.status(500)
				.json({ error: "Internal Server Error", status: 500 });
		}
	});

	app.post("/favorite-location/delete", authMiddleware, async (req: AuthenticatedRequest, res) => {
		try {
			const locationId = Number.parseInt(req.body?.id);

			if (Number.isNaN(locationId)) {
				return res.status(400)
					.json({ error: "Invalid location ID", status: 400 });
			}

			const deleted = await prisma.favoriteLocation.deleteMany({
				where: {
					id: locationId,
					userId: req.user!.id
				}
			});

			if (deleted.count === 0) {
				return res.status(404)
					.json({ error: "Favorite location not found", status: 404 });
			}

			return res.json({ success: true });
		} catch (error) {
			console.error("Error deleting favorite location:", error);
			return res.status(500)
				.json({ error: "Internal Server Error", status: 500 });
		}
	});
}

import { App, Response } from "@tinyhttp/app";
import { prisma } from "../config/database.js";
import { authMiddleware } from "../middleware/auth.js";
import { linkedForSocial } from "../middleware/linked.js";
import { handleServiceError } from "../middleware/errorHandler.js";
import {
	AllianceActionError,
	allianceImageByHash,
	type AllianceImageKind,
	claimReward,
	donateToTreasury,
	hideHeadquarters,
	progressView,
	publicHeadquarters,
	removeAllianceImage,
	setAllianceImage,
	showHeadquarters,
	topLevelAlliances,
	treasuryView
} from "../services/alliance-additions.js";
import { cityClaim } from "../services/region-claims.js";
import { AuthenticatedRequest } from "../types/index.js";
import { createErrorResponse, HTTP_STATUS } from "../utils/response.js";

/**
 * Alliance additions (services/alliance-additions.ts): treasury, goals and
 * missions, avatar and banner, the public headquarters. Every route needs a
 * session and a membership (a player in no alliance gets 403), except the
 * two public reads at the end.
 */

/** Answers a refusal of the service with its own status and text. */
export function handleAllianceError(error: unknown, res: Response) {
	if (error instanceof AllianceActionError) {
		return res.status(error.status)
			.json(createErrorResponse(error.message, error.status));
	}
	return handleServiceError(error as Error, res);
}

export default function (app: App) {
	app.post("/alliance/treasury/donate", authMiddleware, linkedForSocial, async (req: AuthenticatedRequest, res) => {
		try {
			return res.json(await donateToTreasury(prisma, req.user!.id, req.body?.amount));
		} catch (error) {
			return handleAllianceError(error, res);
		}
	});

	// The top-level alliances, for the crest by their name. Public.
	app.get("/alliance-levels/top", async (_req, res) => {
		try {
			return res.set("Cache-Control", "public, max-age=300")
				.json({ alliances: await topLevelAlliances(prisma) });
		} catch (error) {
			console.error("Error listing top-level alliances:", error);
			return res.status(500)
				.json({ error: "Internal Server Error", status: 500 });
		}
	});

	app.get("/alliance/treasury", authMiddleware, async (req: AuthenticatedRequest, res) => {
		try {
			return res.json(await treasuryView(prisma, req.user!.id));
		} catch (error) {
			return handleAllianceError(error, res);
		}
	});

	app.get("/alliance/progress", authMiddleware, async (req: AuthenticatedRequest, res) => {
		try {
			return res.json(await progressView(prisma, req.user!.id));
		} catch (error) {
			return handleAllianceError(error, res);
		}
	});

	app.post("/alliance/progress/claim", authMiddleware, async (req: AuthenticatedRequest, res) => {
		try {
			return res.json(await claimReward(prisma, req.user!.id, req.body?.key));
		} catch (error) {
			return handleAllianceError(error, res);
		}
	});

	for (const kind of ["avatar", "banner"] as AllianceImageKind[]) {
		app.put(`/alliance/${kind}`, authMiddleware, async (req: AuthenticatedRequest, res) => {
			try {
				return res.json(await setAllianceImage(prisma, req.user!.id, kind, req.body?.image));
			} catch (error) {
				return handleAllianceError(error, res);
			}
		});

		app.delete(`/alliance/${kind}`, authMiddleware, async (req: AuthenticatedRequest, res) => {
			try {
				return res.json(await removeAllianceImage(prisma, req.user!.id, kind));
			} catch (error) {
				return handleAllianceError(error, res);
			}
		});
	}

	app.post("/alliance/hq/show", authMiddleware, async (req: AuthenticatedRequest, res) => {
		try {
			return res.json(await showHeadquarters(prisma, req.user!.id));
		} catch (error) {
			return handleAllianceError(error, res);
		}
	});

	app.post("/alliance/hq/hide", authMiddleware, async (req: AuthenticatedRequest, res) => {
		try {
			return res.json(await hideHeadquarters(prisma, req.user!.id));
		} catch (error) {
			return handleAllianceError(error, res);
		}
	});

	// Public. The hash names the bytes for good, so the answer never changes;
	// never a document the browser opens (as /alliance/template/image).
	app.get("/alliance/image/:hash", async (req, res) => {
		try {
			const row = await allianceImageByHash(prisma, req.params["hash"] as string ?? "");
			if (!row) {
				return res.status(HTTP_STATUS.NOT_FOUND)
					.json(createErrorResponse("Not Found", HTTP_STATUS.NOT_FOUND));
			}
			res.setHeader("Content-Type", row.mime);
			res.setHeader("X-Content-Type-Options", "nosniff");
			res.setHeader("Content-Disposition", "attachment");
			res.setHeader("ETag", `"${row.hash}"`);
			res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
			return res.send(Buffer.from(row.image));
		} catch (error) {
			return handleAllianceError(error, res);
		}
	});

	// Public: which alliance holds a city (by Region.cityId or Region.id).
	app.get("/alliances/region/:city", async (req, res) => {
		try {
			const id = /^\d{1,10}$/.test(req.params["city"] ?? "") ? Number(req.params["city"]) : 0;
			const claim = id > 0 ? await cityClaim(prisma, id) : null;
			if (!claim) {
				return res.status(404)
					.json({ error: "Not Found", status: 404 });
			}
			res.setHeader("Cache-Control", "public, max-age=300");
			return res.json(claim);
		} catch (error) {
			return handleAllianceError(error, res);
		}
	});

	// Public: the headquarters that alliances paid to show on the map.
	app.get("/alliances/hq", async (_req, res) => {
		try {
			const list = await publicHeadquarters(prisma);
			res.setHeader("Cache-Control", "public, max-age=60");
			return res.json(list);
		} catch (error) {
			return handleAllianceError(error, res);
		}
	});
}

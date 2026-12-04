#!/usr/bin/env tsx

import { PrismaClient } from "@prisma/client";
import inquirer from "inquirer";
import { enqueueBackgroundOp, wipeAreaPixels } from "../src/services/pixel-moderation.js";
import { UserService } from "../src/services/user.js";
import { BanReason } from "../src/types/index.js";
import { isMainModule, runMain } from "./lib/cli.js";

const adminUserId = -1; // System Account

interface PixelStat {
	userId: number;
	userName: string;
	count: number;
	allianceId: number | null;
}

export function parseCoordinates(input: string): { x: number; y: number } | null {
	const parts = input.split(",")
		.map(s => s.trim());
	if (parts.length !== 2) {
		return null;
	}

	const [x, y] = [Number.parseInt(parts[0]!), Number.parseInt(parts[1]!)];
	if (Number.isNaN(x) || Number.isNaN(y)) {
		return null;
	}

	return { x, y };
}

/** Interactive: asks for the area, lists the painters, and asks before every write. Returns the exit code. */
export async function main(): Promise<number> {
	const prisma = new PrismaClient();
	const userService = new UserService(prisma);
	try {
		const tileAnswers = await inquirer.prompt([
			{
				type: "input",
				name: "topLeftTile",
				message: "Enter top-left tile coordinates (tileX,tileY):",
				validate: (input: string) => {
					const coords = parseCoordinates(input);
					if (!coords) {
						return "Invalid format";
					}
					if (coords.x < 0 || coords.y < 0) {
						return "Invalid tile coordinates";
					}
					return true;
				}
			},

			{
				type: "input",
				name: "topLeftPixel",
				message: "Enter top-left pixel coordinates within tile (x,y):",
				validate: (input: string) => {
					const coords = parseCoordinates(input);
					if (!coords) {
						return "Invalid format";
					}
					if (coords.x < 0 || coords.x >= 1000 || coords.y < 0 || coords.y >= 1000) {
						return "Invalid pixel coordinates";
					}
					return true;
				}
			},

			{
				type: "input",
				name: "bottomRightTile",
				message: "Enter bottom-right tile coordinates (tileX,tileY):",
				validate: (input: string) => {
					const coords = parseCoordinates(input);
					if (!coords) {
						return "Invalid format";
					}
					if (coords.x < 0 || coords.y < 0) {
						return "Invalid tile coordinates";
					}
					return true;
				}
			},

			{
				type: "input",
				name: "bottomRightPixel",
				message: "Enter bottom-right pixel coordinates within tile (x,y):",
				validate: (input: string) => {
					const coords = parseCoordinates(input);
					if (!coords) {
						return "Invalid format";
					}
					if (coords.x < 0 || coords.x >= 1000 || coords.y < 0 || coords.y >= 1000) {
						return "Invalid pixel coordinates";
					}
					return true;
				}
			}
		]);

		const topLeftTile = parseCoordinates(tileAnswers.topLeftTile)!;
		const topLeftPixel = parseCoordinates(tileAnswers.topLeftPixel)!;
		const bottomRightTile = parseCoordinates(tileAnswers.bottomRightTile)!;
		const bottomRightPixel = parseCoordinates(tileAnswers.bottomRightPixel)!;

		if (topLeftTile.x > bottomRightTile.x) {
			throw new Error("Invalid tile range (top-left tile x is greater than bottom-right tile x)");
		}

		if (topLeftTile.y > bottomRightTile.y) {
			throw new Error("Invalid tile range (top-left tile y is greater than bottom-right tile y)");
		}

		if (topLeftTile.x === bottomRightTile.x && topLeftPixel.x > bottomRightPixel.x) {
			throw new Error("Invalid pixel range (top-left x is greater than bottom-right x)");
		}

		if (topLeftTile.y === bottomRightTile.y && topLeftPixel.y > bottomRightPixel.y) {
			throw new Error("Invalid pixel range (top-left y is greater than bottom-right y)");
		}

		const season = 0;

		console.log(`\nSearching for pixels:`);
		console.log(`  From: Tile (${topLeftTile.x},${topLeftTile.y}) Pixel (${topLeftPixel.x},${topLeftPixel.y})`);
		console.log(`  To:   Tile (${bottomRightTile.x},${bottomRightTile.y}) Pixel (${bottomRightPixel.x},${bottomRightPixel.y})\n`);

		const tileQueries = [];
		for (let tileY = topLeftTile.y; tileY <= bottomRightTile.y; tileY++) {
			for (let tileX = topLeftTile.x; tileX <= bottomRightTile.x; tileX++) {
				let x0InTile: number;
				let y0InTile: number;
				let x1InTile: number;
				let y1InTile: number;

				// X range for this tile
				if (tileX === topLeftTile.x && tileX === bottomRightTile.x) {
					// Same tile for start and end X
					x0InTile = topLeftPixel.x;
					x1InTile = bottomRightPixel.x;
				} else if (tileX === topLeftTile.x) {
					// First tile in X range
					x0InTile = topLeftPixel.x;
					x1InTile = 999;
				} else if (tileX === bottomRightTile.x) {
					// Last tile in X range
					x0InTile = 0;
					x1InTile = bottomRightPixel.x;
				} else {
					// Middle tile in X range
					x0InTile = 0;
					x1InTile = 999;
				}

				// Y range for this tile
				if (tileY === topLeftTile.y && tileY === bottomRightTile.y) {
					// Same tile for start and end Y
					y0InTile = topLeftPixel.y;
					y1InTile = bottomRightPixel.y;
				} else if (tileY === topLeftTile.y) {
					// First tile in Y range
					y0InTile = topLeftPixel.y;
					y1InTile = 999;
				} else if (tileY === bottomRightTile.y) {
					// Last tile in Y range
					y0InTile = 0;
					y1InTile = bottomRightPixel.y;
				} else {
					// Middle tile in Y range
					y0InTile = 0;
					y1InTile = 999;
				}

				const query = {
					season,
					tileX,
					tileY,
					x: { gte: x0InTile, lte: x1InTile },
					y: { gte: y0InTile, lte: y1InTile }
				};
				tileQueries.push(query);
				console.log(`  Query: Tile (${tileX},${tileY}) x:[${x0InTile}-${x1InTile}] y:[${y0InTile}-${y1InTile}]`);
			}
		}
		console.log("");

		const pixels = await prisma.pixel.findMany({
			where: {
				OR: tileQueries
			},
			include: {
				user: {
					select: {
						id: true,
						name: true,
						allianceId: true
					}
				}
			}
		});

		console.log(`${pixels.length} pixels`);

		if (pixels.length === 0) {
			throw new Error("No pixels found in the specified region.");
		}

		const userStats = new Map<number, PixelStat>();
		for (const pixel of pixels) {
			const userId = pixel.user.id;
			const existing = userStats.get(userId);
			if (existing) {
				existing.count++;
			} else {
				userStats.set(userId, {
					userId,
					userName: pixel.user.name,
					count: 1,
					allianceId: pixel.user.allianceId
				});
			}
		}

		const sortedStats = [...userStats.values()].sort((a, b) => b.count - a.count);
		console.log(`${pixels.length} pixels drawn by ${sortedStats.length} users\n`);

		for (const stat of sortedStats) {
			console.log(`  User ${stat.userName}#${stat.userId}: ${stat.count} pixels`);
		}

		console.log("");

		const answer = await inquirer.prompt([
			{
				type: "confirm",
				name: "confirmed",
				message: `Delete ${pixels.length} pixels?`,
				default: false
			}
		]);

		if (!answer.confirmed) {
			throw new Error("Cancelled.");
		}

		console.log("\nMoving pixels to the recycle bin...");

		// Through the moderation service (audit D35): the pixels stay restorable
		// for the appeal window, User/Alliance/region counters are adjusted from
		// the archived rows, and the tiles are redrawn.
		const wipe = await wipeAreaPixels(prisma, {
			season,
			x0: topLeftTile.x * 1000 + topLeftPixel.x,
			y0: topLeftTile.y * 1000 + topLeftPixel.y,
			x1: bottomRightTile.x * 1000 + bottomRightPixel.x,
			y1: bottomRightTile.y * 1000 + bottomRightPixel.y,
			deletedBy: adminUserId
		});
		console.log(`Moved ${wipe.deleted} pixel(s) to the recycle bin (batch ${wipe.batchId}, ${wipe.tiles} tile(s) redrawn).`);

		for (const userId of sortedStats.map(stat => stat.userId)) {
			await prisma.userNote.create({
				data: {
					userId: adminUserId,
					reportedUserId: userId,
					content: `${userStats.get(userId)?.count || 0} pixels were removed by the clear-pixels script (recycle-bin batch ${wipe.batchId}).`
				}
			});
		}
		const banAnswer = await inquirer.prompt([
			{
				type: "confirm",
				name: "shouldBan",
				message: "Ban users?",
				default: false
			}
		]);

		if (banAnswer.shouldBan) {
			const userChoices = sortedStats.map(stat => ({
				name: `User ${stat.userName}#${stat.userId} - ${stat.count} pixel(s)`,
				value: stat.userId
			}));

			const selectedUsers = await inquirer.prompt([
				{
					type: "checkbox",
					name: "users",
					message: "Users to ban:",
					choices: userChoices
				}
			]);

			if (selectedUsers.users.length > 0) {
				const banReasonAnswer = await inquirer.prompt([
					{
						type: "list",
						name: "reason",
						message: "Ban reason:",
						choices: Object.entries(BanReason)
							.map(([key, value]) => ({ name: key, value }))
					}
				]);

				const notesAnswer = await inquirer.prompt([
					{
						type: "input",
						name: "notes",
						message: "Ban notes (minimum 5 characters):",
						validate: (input: string) => {
							if (input.length < 5) {
								return "Notes must be at least 5 characters";
							}
							return true;
						}
					}
				]);



				console.log("Banning users...");
				for (const userId of selectedUsers.users) {
					const user = sortedStats.find(s => s.userId === userId);
					if (!user) {
						continue;
					}

					console.log(`  Banning ${user.userName}#${userId}`);

					// The ban service wipes the user's pixels into the recycle bin and
					// cascades over shared addresses like a staff ban (audit D35).
					await userService.ban(userId, true, banReasonAnswer["reason"] as BanReason, false, adminUserId);

					await prisma.userNote.create({
						data: {
							userId: adminUserId,
							reportedUserId: userId,
							content: `Banned: ${notesAnswer.notes}`
						}
					});

					console.log(`  ✓ ${user.userName}#${userId} banned`);
				}
			}
		}

		// A ban moves the pixels to the recycle bin in the background. Wait for
		// that queue before the process exits, or the wipe would stop half-way.
		await enqueueBackgroundOp("clear-pixels: wait for ban wipes", () => Promise.resolve());
		await prisma.$disconnect();
	} catch (error) {
		console.error(error);
		await prisma.$disconnect();
		return 1;
	}
	return 0;
}

if (isMainModule(import.meta.url)) {
	runMain(() => main());
}

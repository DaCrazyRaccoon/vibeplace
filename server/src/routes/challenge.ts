import { App } from "@tinyhttp/app";

/** Same-origin, single-slash paths only: "//host" and "/\\host" are refused (audit BUG-6). */
const SAFE_RETURN_PATH = /^\/(?![/\\])/;

export default function (app: App) {
	app.get("/challenge", async (req, res) => {
		// Handle post-WAF challenge redirect back to the app
		const requested = req.query["r"];
		const returnTo = typeof requested === "string" && SAFE_RETURN_PATH.test(requested) ? requested : "/";
		return res.redirect(returnTo);
	});
}

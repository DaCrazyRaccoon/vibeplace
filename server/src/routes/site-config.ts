import { App } from "@tinyhttp/app";
import { paintArea } from "../config/paint-area.js";
import { emailDeliveryAvailable, signupEmailRequired } from "../services/account-security.js";

export default function (app: App) {
	/** Public: the owner's switches that change what the pages show. No secrets. */
	app.get("/site/config", (_req, res) => {
		res.setHeader("Cache-Control", "no-store");
		return res.json({ signupEmail: signupEmailRequired(), email: emailDeliveryAvailable(), paintArea: paintArea() });
	});
}

// The small script on our sign-in pages, as text, because it runs in the browser and not
// in the Worker. It sends each form to Better Auth and follows the address it returns.
export const PAGE_SCRIPT = `
const errorText = document.getElementById("error");
// The signed request that the AI app started. Better Auth needs it back at every step.
const query = new URLSearchParams(location.search);
// An earlier try may have added these. They are not part of the app's request.
query.delete("error");
query.delete("error_description");
const oauthQuery = query.has("sig") ? query.toString() : undefined;

async function call(path, body) {
	const response = await fetch("/api/auth" + path, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify(body),
	});
	const reply = await response.json().catch(() => null);
	if (!response.ok) {
		if (reply?.code === "INVALID_TOKEN") {
			throw new Error("This link has expired or was already used. Ask for a new one.");
		}
		const wait = response.status === 429 ? "Too many tries. Wait a minute, then try again." : undefined;
		throw new Error(wait ?? reply?.message ?? reply?.error_description ?? "That did not work. Try again.");
	}
	return reply;
}

const actions = {
	"sign-in": ({ email, password }) => call("/sign-in/email", { email, password, oauth_query: oauthQuery }),
	"sign-up": ({ name, email, password }) => call("/sign-up/email", { name, email, password, oauth_query: oauthQuery }),
	"company-sign-in": ({ email }) => call("/sign-in/sso", { email, oauth_query: oauthQuery }),
	"add-company-sign-in": async (fields) => {
		await call("/sso/register", fields);
		return { url: "/company-sign-in" };
	},
	"check-domain": async (_, { provider }) => {
		await call("/sso/verify-domain", { providerId: provider });
		return { url: "/company-sign-in" };
	},
	"remove-company-sign-in": async (_, { provider }) => {
		await call("/sso/delete-provider", { providerId: provider });
		return { url: "/company-sign-in" };
	},
	"forgot-password": async ({ email }) => {
		await call("/request-password-reset", { email, redirectTo: "/reset-password" });
		// The same words whether or not there is an account, so nobody can find out.
		return { notice: "If this email address has an account, a link is on its way. Check your spam folder too." };
	},
	"reset-password": async ({ password, again }) => {
		if (password !== again) {
			throw new Error("The two passwords are not the same.");
		}
		const token = new URLSearchParams(location.search).get("token");
		await call("/reset-password", { newPassword: password, token });
		return { notice: "Your password is changed. Go back to your AI app and connect again." };
	},
	company: async (_, { company }) => {
		await call("/organization/set-active", { organizationId: company });
		return call("/oauth2/continue", { postLogin: true, oauth_query: oauthQuery });
	},
	allow: async (_, { company }) => {
		// Allow the company named on this page, even if another tab has switched since.
		await call("/organization/set-active", { organizationId: company });
		return call("/oauth2/consent", { accept: true, oauth_query: oauthQuery });
	},
	deny: () => call("/oauth2/consent", { accept: false, oauth_query: oauthQuery }),
	"sign-out": async () => {
		await call("/sign-out", {});
		return { url: "/sign-in" + location.search };
	},
};

async function run(element, fields) {
	errorText.textContent = "";
	errorText.className = "";
	const buttons = document.querySelectorAll("button");
	buttons.forEach((button) => { button.disabled = true; });
	try {
		const reply = await actions[element.dataset.action](fields, element.dataset);
		if (reply?.url) {
			location.assign(reply.url);
			return;
		}
		if (reply?.notice) {
			// Done. The buttons stay off, so the form isn't sent twice by accident.
			errorText.className = "notice";
			errorText.textContent = reply.notice;
			return;
		}
		if (query.get("for") === "company-sign-in") {
			location.assign("/company-sign-in");
			return;
		}
		// Not an error, so not in red.
		errorText.className = "notice";
		errorText.textContent = "You are signed in. Go back to your AI app and connect again.";
	} catch (error) {
		errorText.textContent = error.message;
	}
	buttons.forEach((button) => { button.disabled = false; });
}

for (const form of document.querySelectorAll("form")) {
	form.addEventListener("submit", (event) => {
		event.preventDefault();
		run(form, Object.fromEntries(new FormData(form)));
	});
}
for (const button of document.querySelectorAll("button[data-action]")) {
	button.addEventListener("click", () => run(button, {}));
}
`;

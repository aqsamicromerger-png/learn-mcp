import { auth } from "./index.ts";
import { NOTES_SCOPE } from "./options.ts";
import { PAGE_SCRIPT } from "./page-script.ts";

// What each permission means, in words for the user. An unknown one is shown as it is.
const SCOPE_TEXT = new Map([
	[
		NOTES_SCOPE,
		"Read, add and delete your own notes in this company, and list its members if you are an admin",
	],
	["offline_access", "Stay connected until you remove the app"],
]);

// Text that is already safe HTML, so that html`` doesn't escape it twice.
interface Html {
	safe: string;
}

// Builds HTML and escapes every value put into it. App and company names are typed by
// strangers, so without this a name could smuggle a script into our sign-in page.
function html(parts: TemplateStringsArray, ...values: Array<string | Html>): Html {
	const escaped = values.map((value) =>
		typeof value === "string"
			? value.replaceAll(/[&<>"']/g, (character) => `&#${character.charCodeAt(0)};`)
			: value.safe,
	);
	return { safe: String.raw({ raw: parts }, ...escaped) };
}

function join(items: Array<Html>): Html {
	return { safe: items.map((item) => item.safe).join("") };
}

const STYLE = `
:root { color-scheme: light dark; font-family: system-ui, sans-serif; }
body { max-width: 24rem; margin: 10vh auto; padding: 0 1rem; line-height: 1.5; }
label { display: block; margin: 1rem 0; }
input { display: block; width: 100%; box-sizing: border-box; padding: .6rem; font: inherit; }
code { overflow-wrap: anywhere; }
button { padding: .6rem 1rem; margin: .25rem .25rem .25rem 0; font: inherit; cursor: pointer; }
[role=alert] { color: light-dark(#b00020, #ff8a94); }
[role=alert].notice { color: inherit; }
`;

function page(title: string, body: Html, status = 200): Response {
	// Only the script and style that carry this one-time value may run on the page.
	const nonce = crypto.randomUUID();
	const document = html`<!doctype html>
		<html lang="en">
			<head>
				<meta charset="utf-8" />
				<meta name="viewport" content="width=device-width" />
				<title>${title} · Stockroom Notes</title>
				<style nonce="${nonce}">${{ safe: STYLE }}</style>
			</head>
			<body>
				<h1>${title}</h1>
				${body}
				<p role="alert" id="error"></p>
				<script nonce="${nonce}">
					${{ safe: PAGE_SCRIPT }};
				</script>
			</body>
		</html>`;
	return new Response(document.safe, {
		status,
		headers: {
			"content-type": "text/html; charset=utf-8",
			"cache-control": "no-store",
			"content-security-policy": `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
			// The page's address holds the sign-in request, so other sites never see it.
			"referrer-policy": "same-origin",
			"x-content-type-options": "nosniff",
		},
	});
}

function problem(text: string): Response {
	return page("Something went wrong", html`<p>${text}</p>`, 400);
}

const START_AGAIN =
	"This sign-in link is not valid or has expired. Go back to your AI app and connect again.";

// Why a sign-in through a company failed. The address only holds a code, and never text that
// we show, because anyone can make a link to this page.
const SSO_PROBLEMS = new Map([
	["not_a_member", "An admin removed you from this company. Ask them to let you in again."],
	["wrong_email_domain", "Your company sent an email address that is not on its own domain."],
	[
		"account not linked",
		"This email address already has an account with a password. Sign in with the password.",
	],
]);

function ssoProblem(code: string): Html {
	const text = SSO_PROBLEMS.get(code) ?? "Signing in with your company did not work. Try again.";
	return html`<p role="alert">${text}</p>`;
}

// Keeps the AI app's sign-in request in the address when the user moves between our pages.
function signInPage(request: Request): Response {
	const { search, searchParams } = new URL(request.url);
	const error = searchParams.get("error");
	return page(
		"Sign in",
		html`${error === null ? "" : ssoProblem(error)}
			<form data-action="sign-in">
				<label>Email <input name="email" type="email" autocomplete="email" required /></label>
				<label
					>Password <input name="password" type="password" autocomplete="current-password" required
				/></label>
				<button>Sign in</button>
			</form>
			<p><a href="${`/forgot-password${search}`}">Forgot password?</a></p>
			<details>
				<summary>Sign in with your company</summary>
				<form data-action="company-sign-in">
					<label
						>Work email <input name="email" type="email" autocomplete="email" required
					/></label>
					<button>Continue</button>
				</form>
			</details>
			<details>
				<summary>New here? Create an account</summary>
				<form data-action="sign-up">
					<label>Name <input name="name" autocomplete="name" maxlength="100" required /></label>
					<label>Email <input name="email" type="email" autocomplete="email" required /></label>
					<label
						>Password, 8 characters or more
						<input
							name="password"
							type="password"
							autocomplete="new-password"
							minlength="8"
							maxlength="128"
							required
					/></label>
					<button>Create account</button>
				</form>
			</details>`,
	);
}

function forgotPasswordPage(request: Request): Response {
	const { search } = new URL(request.url);
	return page(
		"Forgot password",
		html`<p>
				Enter the email address of your account. We will send you a link to choose a new password.
			</p>
			<form data-action="forgot-password">
				<label>Email <input name="email" type="email" autocomplete="email" required /></label>
				<button>Send the link</button>
			</form>
			<p><a href="${`/sign-in${search}`}">Back to sign in</a></p>`,
	);
}

// The link in the email goes to Better Auth first. It checks the token, and then sends the
// browser here with the token, or with an error if the link is no longer good.
function resetPasswordPage(request: Request): Response {
	const { searchParams } = new URL(request.url);
	if (!searchParams.get("token") || searchParams.has("error")) {
		return page(
			"This link does not work",
			html`<p>It has expired or was already used.</p>
				<p><a href="/forgot-password">Send a new link</a></p>`,
			400,
		);
	}
	return page(
		"Choose a new password",
		html`<p>This signs you out everywhere. You will connect your AI apps again.</p>
			<form data-action="reset-password">
				<label
					>New password, 8 characters or more
					<input
						name="password"
						type="password"
						autocomplete="new-password"
						minlength="8"
						maxlength="128"
						required
				/></label>
				<label
					>The same password again
					<input name="again" type="password" autocomplete="new-password" maxlength="128" required
				/></label>
				<button>Change password</button>
			</form>`,
	);
}

async function selectCompanyPage(request: Request): Promise<Response> {
	const session = await auth.api.getSession({ headers: request.headers });
	if (session === null) {
		return problem(START_AGAIN);
	}
	const companies = await auth.api.listOrganizations({ headers: request.headers });
	return page(
		"Choose a company",
		html`<p>The app will only see this company's data.</p>
			${join(companies.map(({ id, name }) => html`<p><button data-action="company" data-company="${id}">${name}</button></p>`))}`,
	);
}

// Where an admin connects the company's own sign-in service, such as Okta or Entra ID.
async function companySignInPage(request: Request): Promise<Response> {
	const { headers } = request;
	const session = await auth.api.getSession({ headers });
	if (session === null) {
		return page(
			"Company sign-in",
			html`<p>
				<a href="/sign-in?for=company-sign-in">Sign in</a> as an admin of your company first.
			</p>`,
		);
	}
	const { role } = await auth.api.getActiveMemberRole({ headers });
	if (role !== "admin") {
		return page("Company sign-in", html`<p>Only an admin of the company can set this up.</p>`, 403);
	}
	const { providers } = await auth.api.listSSOProviders({ headers });
	const provider = providers.find(
		({ organizationId }) => organizationId === session.session.activeOrganizationId,
	);
	if (provider === undefined) {
		return page(
			"Company sign-in",
			html`<p>
					Your staff can sign in with your own service, such as Okta or Microsoft Entra ID. Create
					an OpenID Connect web app there, then fill this in.
				</p>
				<form data-action="add-company-sign-in">
					<label
						>Issuer address
						<input name="issuer" type="url" placeholder="https://acme.okta.com" required
					/></label>
					<label
						>Email domain of your staff <input name="domain" placeholder="acme.com" required
					/></label>
					<label>Client ID <input name="clientId" autocomplete="off" required /></label>
					<label
						>Client secret <input name="clientSecret" type="password" autocomplete="off" required
					/></label>
					<button>Save</button>
				</form>`,
		);
	}

	const { providerId, domain, issuer, domainVerified } = provider;
	const callback = `${new URL(request.url).origin}/api/auth/sso/callback/${providerId}`;
	const proof = domainVerified
		? html`<p>The domain is proved. Your staff can sign in with their work email address.</p>`
		: await describeDomainProof(headers, providerId, domain);
	return page(
		"Company sign-in",
		html`<p><strong>${domain}</strong> signs in with <strong>${issuer}</strong>.</p>
			<p>Allow this redirect address in your sign-in service: <code>${callback}</code></p>
			${proof}
			<p>
				Removing it stops new sign-ins. Apps that are already connected keep working until you
				remove the person from the company.
			</p>
			<button data-action="remove-company-sign-in" data-provider="${providerId}">Remove</button>`,
	);
}

async function describeDomainProof(
	headers: Headers,
	providerId: string,
	domain: string,
): Promise<Html> {
	const { domainVerificationToken } = await auth.api.requestDomainVerification({
		headers,
		body: { providerId },
	});
	return html`<p>
			Nobody can sign in yet. First prove that <strong>${domain}</strong> is yours: add this TXT
			record in its DNS.
		</p>
		<p>Name: <code>_better-auth-token-${providerId}.${domain}</code></p>
		<p>Value: <code>${domainVerificationToken}</code></p>
		<button data-action="check-domain" data-provider="${providerId}">Check the record</button>`;
}

// Where the app gets its answer. The user should recognise this address.
function describeReturnAddress(redirectUri: string): Html {
	const url = URL.parse(redirectUri);
	const isThisComputer = url !== null && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
	return isThisComputer
		? html`<p>
				After this you go back to <strong>a program on your own computer</strong>. Only continue if
				you just started connecting it yourself.
			</p>`
		: html`<p>After this you go back to <strong>${url?.host || redirectUri}</strong>.</p>`;
}

async function consentPage(request: Request): Promise<Response> {
	const url = new URL(request.url);
	const oauthQuery = url.search.slice(1);
	const clientId = url.searchParams.get("client_id") ?? "";
	const session = await auth.api.getSession({ headers: request.headers });
	if (session === null) {
		return problem(START_AGAIN);
	}
	// This also checks the signature on the address, so nobody can change what we show.
	const client = await auth.api
		.getOAuthClientPublicPrelogin({ body: { client_id: clientId, oauth_query: oauthQuery } })
		.catch(() => null);
	const companies = await auth.api.listOrganizations({ headers: request.headers });
	const company = companies.find(({ id }) => id === session.session.activeOrganizationId);
	if (client === null || company === undefined) {
		return problem(START_AGAIN);
	}

	// With a metadata document the app's ID is an address that only its owner controls.
	const identity = URL.canParse(clientId)
		? html`<p>Its identity is confirmed by <strong>${new URL(clientId).host}</strong>.</p>`
		: html`<p>
				<strong>We could not confirm who made this app.</strong> It chose this name itself.
			</p>`;
	const scopes = (url.searchParams.get("scope") ?? "").split(" ").filter(Boolean);
	return page(
		"Allow access?",
		html`<p>
				<strong>${client.client_name ?? "An app without a name"}</strong> wants to use your account
				<strong>${session.user.email}</strong> in the company <strong>${company.name}</strong>.
			</p>
			${identity} ${describeReturnAddress(url.searchParams.get("redirect_uri") ?? "")}
			<ul>
				${join(scopes.map((scope) => html`<li>${SCOPE_TEXT.get(scope) ?? scope}</li>`))}
			</ul>
			<button data-action="allow" data-company="${company.id}">Allow</button>
			<button data-action="deny">Don't allow</button>
			<p><button data-action="sign-out">Use another account</button></p>`,
	);
}

// Our own pages, or null when the address is not one of them.
export async function handlePage(request: Request): Promise<Response | null> {
	if (request.method !== "GET") {
		return null;
	}
	switch (new URL(request.url).pathname) {
		case "/sign-in":
			return signInPage(request);
		case "/forgot-password":
			return forgotPasswordPage(request);
		case "/reset-password":
			return resetPasswordPage(request);
		case "/company-sign-in":
			return companySignInPage(request);
		case "/select-company":
			return selectCompanyPage(request);
		case "/consent":
			return consentPage(request);
		default:
			return null;
	}
}

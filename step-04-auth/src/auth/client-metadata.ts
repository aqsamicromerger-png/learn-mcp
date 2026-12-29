import type { CimdOptions } from "@better-auth/cimd";

// The AI apps that may identify themselves with a Client ID Metadata Document: a page
// that describes the app, at the URL the app uses as its ID. Fetching a URL that a
// stranger chose is risky, so we only ever fetch from these two hosts.
const APP_ORIGINS = new Set(["https://claude.ai", "https://chatgpt.com"]);

export function isKnownAppUrl(value: string): boolean {
	const url = URL.parse(value);
	return url !== null && APP_ORIGINS.has(url.origin) && url.username === "" && url.password === "";
}

// Better Auth leaves this fetch to us, because its own version needs Node's network
// modules. It already limits the time and the size of every fetch.
export const fetchClientMetadata: CimdOptions["fetchClientMetadataResource"] = async (
	input,
	init,
) => {
	const request = new Request(input, init);
	if (!isKnownAppUrl(request.url)) {
		throw new TypeError("Refused to fetch app details from an unknown host");
	}
	const response = await fetch(request, { redirect: "manual" });
	// A redirect could lead to a host that isn't on the list. 304 is not a redirect: it
	// means "not changed", and Better Auth then keeps the copy it already has.
	if (response.status >= 300 && response.status < 400 && response.status !== 304) {
		throw new TypeError("Refused a redirect while fetching app details");
	}
	return response;
};

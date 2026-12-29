import { z } from "zod";

interface EmailSettings {
	apiKey: string;
	/** The sender. Resend only accepts an address on a domain that it has verified. */
	from: string;
}

const resendErrorSchema = z.object({ name: z.string() });

// Sends one email through Resend's API. A plain fetch is enough, so there is no new package.
async function sendEmail(
	{ apiKey, from }: EmailSettings,
	message: { to: string; subject: string; text: string },
): Promise<void> {
	const response = await fetch("https://api.resend.com/emails", {
		method: "POST",
		headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
		body: JSON.stringify({ from, ...message }),
		signal: AbortSignal.timeout(10_000),
	});
	if (!response.ok) {
		// Only the status and the error's name go to our logs. Resend's full message can
		// contain an email address. A 403 usually means the sender's domain isn't verified.
		const error = resendErrorSchema.safeParse(await response.json().catch(() => null));
		const name = error.success ? error.data.name : "unknown error";
		throw new Error(`Resend refused the email: ${response.status} ${name}`);
	}
}

// The email with the reset link. It leaves out the user's name, because whoever signed up
// chose it, and could use it to send their own words to someone else's address.
export function sendResetEmail(settings: EmailSettings, to: string, url: string): Promise<void> {
	return sendEmail(settings, {
		to,
		subject: "Reset your Stockroom Notes password",
		text: `Someone asked to reset the password of your Stockroom Notes account.

To choose a new password, open this link. It works once, and for one hour:
${url}

If you didn't ask for this, ignore this email. Your password stays the same.`,
	});
}

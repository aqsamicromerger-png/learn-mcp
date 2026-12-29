// An error the model can act on, instead of a crash it can't understand.
export function errorResult(text: string) {
	return { isError: true, content: [{ type: "text" as const, text }] };
}

// Runs a tool's work. If it fails unexpectedly, for example because storage is down, the
// details go to our logs and the model gets a message that says what to do next.
export async function withErrorMessage<T>(message: string, work: () => Promise<T>) {
	try {
		return await work();
	} catch (error) {
		console.error(message, error);
		return errorResult(message);
	}
}

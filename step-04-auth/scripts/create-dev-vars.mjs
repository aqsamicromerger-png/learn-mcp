import { randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";

// Makes .dev.vars with a new random secret for this computer. The "wx" flag stops with an
// error if the file is already there, so an existing secret is never replaced.
const secret = randomBytes(32).toString("hex");
writeFileSync(".dev.vars", `BETTER_AUTH_SECRET=${secret}\n`, { flag: "wx" });
process.stdout.write(
	"Created .dev.vars. Git ignores this file, so never commit it or paste it anywhere.\n",
);

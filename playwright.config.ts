import { defineConfig } from "@playwright/test";

export default defineConfig({
	testDir: "tests",
	fullyParallel: true,
	forbidOnly: !!process.env.CI,
	reporter: "list",
	use: {
		// Use the installed Chrome, so there's no separate browser to download.
		channel: "chrome",
		viewport: { width: 800, height: 600 },
		trace: "retain-on-failure"
	}
});

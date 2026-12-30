import type { Locator } from "@playwright/test";
import { expect, imageUrl, movePointerAway, script, summaryUrl, test } from "./fixtures";

const turing = '<a href="https://en.wikipedia.org/wiki/Alan_Turing">Turing</a>';
const cat = '<a href="https://en.wikipedia.org/wiki/Cat">Cat</a>';

/** Longer than the script's hover delay, for checking that nothing happens. */
const pastHoverDelay = 600;

async function getBox(locator: Locator) {
	const box = await locator.boundingBox();
	if (!box) throw new Error("Element isn't visible");
	return box;
}

test.beforeEach(({ wikipedia }) => {
	wikipedia.addArticle("Alan_Turing", { text: "English mathematician.", image: true });
	wikipedia.addArticle("Cat", { text: "Small domesticated carnivore." });
});

test.describe("content", () => {
	test("shows the title, summary and image on hover", async ({ page, open, popover }, testInfo) => {
		await open(turing);
		await page.getByRole("link", { name: "Turing" }).hover();

		await expect(popover).toBeVisible();
		await expect(popover.locator("strong")).toHaveText("Alan Turing");
		await expect(popover.locator("p")).toHaveText("English mathematician.");
		await expect(popover.locator("img")).toHaveJSProperty("naturalWidth", 330);

		// Not compared with anything; it's there to look at.
		await page.screenshot({ path: testInfo.outputPath("preview.png") });
	});

	test("shows only text when the article has no image", async ({ page, open, popover }) => {
		await open(cat);
		await page.getByRole("link", { name: "Cat" }).hover();

		await expect(popover).toBeVisible();
		await expect(popover.locator("img")).toBeHidden();
	});

	test("clears the previous article's image", async ({ page, open, popover }) => {
		await open(`${turing} ${cat}`);
		await page.getByRole("link", { name: "Turing" }).hover();
		await expect(popover.locator("img")).toHaveAttribute("src", /^data:/);

		await page.getByRole("link", { name: "Cat" }).hover();
		await expect(popover.locator("strong")).toHaveText("Cat");
		await expect(popover.locator("img")).toBeHidden();
	});

	test("uses the link's language, over HTTPS", async ({ page, open, popover, wikipedia }) => {
		wikipedia.addArticle("K%C3%B6ln", { host: "de.wikipedia.org", text: "Stadt am Rhein." });
		await open('<a href="http://de.wikipedia.org/wiki/K%C3%B6ln">Cologne</a>');
		await page.getByRole("link", { name: "Cologne" }).hover();

		await expect(popover.locator("strong")).toHaveText("Köln");
		expect(wikipedia.requests).toEqual([summaryUrl("K%C3%B6ln", "de.wikipedia.org")]);
	});

	test("identifies itself using the script's header", async ({ page, open, popover, wikipedia }) => {
		await open(turing);
		await page.getByRole("link", { name: "Turing" }).hover();
		await expect(popover.locator("img")).toHaveAttribute("src", /^data:/);

		const userAgent = `Wikipedia-link-preview/${script.version} (${script.namespace})`;
		expect(wikipedia.headers).toEqual([
			{ "Api-User-Agent": userAgent },
			{ "Api-User-Agent": userAgent }
		]);
	});

	test("ignores links that aren't Wikipedia articles", async ({ page, open, popover, wikipedia }) => {
		await open(`
			<a href="https://example.com/wiki/Cat">Other site</a>
			<a href="https://en.wikipedia.org/wiki/File:Cat.jpg">File page</a>
			<a href="https://en.wikipedia.org/wiki/user_talk%3AExample">Talk page</a>
		`);

		for (const name of ["Other site", "File page", "Talk page"]) {
			await page.getByRole("link", { name }).hover();
			await page.waitForTimeout(pastHoverDelay);
			await expect(popover).toBeHidden();
		}

		expect(wikipedia.requests).toEqual([]);
	});

	test("allows articles with a colon in the title", async ({ page, open, popover, wikipedia }) => {
		wikipedia.addArticle("2001%3A_A_Space_Odyssey", { text: "1968 film." });
		await open('<a href="https://en.wikipedia.org/wiki/2001:_A_Space_Odyssey">Film</a>');
		await page.getByRole("link", { name: "Film" }).hover();

		await expect(popover.locator("strong")).toHaveText("2001: A Space Odyssey");
		await expect(popover.locator("p")).toHaveText("1968 film.");
	});

	test("works on links added after the page loads", async ({ page, open, popover }) => {
		await open("<main></main>");
		await page.locator("main").evaluate((main, html) => { main.innerHTML = `<p>${html}</p>`; }, cat);
		await page.getByRole("link", { name: "Cat" }).hover();

		await expect(popover).toBeVisible();
	});
});

test.describe("hover", () => {
	test("hides when the pointer leaves", async ({ page, open, popover }) => {
		await open(cat);
		await page.getByRole("link", { name: "Cat" }).hover();
		await expect(popover).toBeVisible();

		await movePointerAway(page);
		await expect(popover).toBeHidden();
	});

	test("requests nothing when the pointer only passes over", async ({ page, open, popover, wikipedia }) => {
		await open(cat);
		await page.getByRole("link", { name: "Cat" }).hover();
		await movePointerAway(page);
		await page.waitForTimeout(pastHoverDelay);

		await expect(popover).toBeHidden();
		expect(wikipedia.requests).toEqual([]);
	});

	test("stays hidden if the pointer leaves while loading", async ({ page, open, popover, wikipedia }) => {
		const release = wikipedia.hold(summaryUrl("Cat"));
		await open(cat);
		await page.getByRole("link", { name: "Cat" }).hover();
		await expect.poll(() => wikipedia.count(summaryUrl("Cat"))).toBe(1);

		await movePointerAway(page);
		release();
		await page.waitForTimeout(200);
		await expect(popover).toBeHidden();
	});

	test("hides when the page removes the link", async ({ page, open, popover }) => {
		await open(cat);
		const link = page.getByRole("link", { name: "Cat" });
		await link.hover();
		await expect(popover).toBeVisible();

		await link.evaluate(element => element.remove());
		await expect(popover).toBeHidden();
	});
});

test.describe("keyboard", () => {
	test("shows on focus and hides on blur", async ({ page, open, popover }) => {
		await open(`${cat} <button>Next</button>`);
		await page.keyboard.press("Tab");
		await expect(page.getByRole("link", { name: "Cat" })).toBeFocused();
		await expect(popover).toBeVisible();

		await page.keyboard.press("Tab");
		await expect(popover).toBeHidden();
	});

	test("Escape hides the preview", async ({ page, open, popover }) => {
		await open(cat);
		await page.keyboard.press("Tab");
		await expect(popover).toBeVisible();

		await page.keyboard.press("Escape");
		await expect(popover).toBeHidden();
	});

	test("stays open while focused after the pointer leaves", async ({ page, open, popover }) => {
		await open(cat);
		await page.keyboard.press("Tab");
		await page.getByRole("link", { name: "Cat" }).hover();
		await page.waitForTimeout(pastHoverDelay);
		await movePointerAway(page);
		await page.waitForTimeout(100);

		await expect(popover).toBeVisible();
	});

	test("focus from a mouse click doesn't keep it open", async ({ page, open, popover }) => {
		await open(cat);
		const link = page.getByRole("link", { name: "Cat" });
		await link.evaluate(element => element.addEventListener("click", event => event.preventDefault()));
		await link.click();
		await expect(link).toBeFocused();
		await expect(popover).toBeVisible();

		await movePointerAway(page);
		await expect(popover).toBeHidden();
	});
});

test.describe("position", () => {
	test("sits just below the link", async ({ page, open, popover }) => {
		await open(cat);
		const link = page.getByRole("link", { name: "Cat" });
		await link.hover();
		await expect(popover).toBeVisible();

		const linkBox = await getBox(link);
		const box = await getBox(popover);
		expect(box.x).toBeCloseTo(linkBox.x, 0);
		expect(box.y).toBeCloseTo(linkBox.y + linkBox.height + 8, 0);
	});

	test("flips above and stays on screen in the bottom right corner", async ({ page, open, popover }) => {
		await open(`<div style="position: fixed; right: 10px; bottom: 10px">${turing}</div>`);
		const link = page.getByRole("link", { name: "Turing" });
		await link.hover();
		await expect(popover).toBeVisible();

		const box = await getBox(popover);
		expect(box.y).toBeGreaterThanOrEqual(0);
		expect(box.y + box.height).toBeLessThanOrEqual((await getBox(link)).y);
		expect(box.x + box.width).toBeLessThanOrEqual(800);
	});

	test("follows a focused link when the page scrolls", async ({ page, open, popover }) => {
		await open(`<div style="height: 200px"></div>${cat}<div style="height: 2000px"></div>`);
		const link = page.getByRole("link", { name: "Cat" });
		await page.keyboard.press("Tab");
		await expect(popover).toBeVisible();
		const before = await getBox(popover);

		await page.evaluate(() => window.scrollBy(0, 100));
		await expect.poll(async () => (await getBox(popover)).y).toBeCloseTo(before.y - 100, 0);
		expect((await getBox(link)).y).toBeLessThan((await getBox(popover)).y);
	});

	test("doesn't change size when the image arrives", async ({ page, open, popover, wikipedia }) => {
		const release = wikipedia.hold(imageUrl("Alan_Turing"));
		await open(turing);
		await page.getByRole("link", { name: "Turing" }).hover();
		await expect(popover).toBeVisible();
		const before = await getBox(popover);
		expect(before.height).toBeGreaterThan(200);

		release();
		await expect(popover.locator("img")).toHaveJSProperty("naturalWidth", 330);
		expect(await getBox(popover)).toEqual(before);
	});
});

test.describe("caching", () => {
	test("requests each article and image once", async ({ page, open, popover, wikipedia }) => {
		await open(turing);

		for (let visit = 0; visit < 2; visit++) {
			await page.getByRole("link", { name: "Turing" }).hover();
			await expect(popover.locator("img")).toHaveAttribute("src", /^data:/);
			await movePointerAway(page);
			await expect(popover).toBeHidden();
		}

		expect(wikipedia.requests).toEqual([summaryUrl("Alan_Turing"), imageUrl("Alan_Turing")]);
	});

	test("requests an article once for different forms of its URL", async ({ page, open, popover, wikipedia }) => {
		const hrefs = [
			"https://en.wikipedia.org/wiki/Alan_Turing",
			"https://en.m.wikipedia.org/wiki/Alan_Turing",
			"https://en.wikipedia.org/wiki/Alan_Turing?action=view#Early_life",
			"https://en.wikipedia.org/wiki/alan%20%54uring_"
		];
		await open(hrefs.map(href => `<p><a href="${href}">Turing</a></p>`).join(""));

		for (const link of await page.getByRole("link", { name: "Turing" }).all()) {
			await link.hover();
			await expect(popover.locator("strong")).toHaveText("Alan Turing");
			await movePointerAway(page);
			await expect(popover).toBeHidden();
		}

		expect(wikipedia.requests).toEqual([summaryUrl("Alan_Turing"), imageUrl("Alan_Turing")]);
	});

	const temporaryFailures = {
		"a network error": { failure: "error" },
		"a timeout": { failure: "timeout" },
		"rate limiting": { status: 429, type: "text/plain", body: "" },
		"a server error": { status: 503, type: "text/plain", body: "" }
	} as const;

	for (const [name, failure] of Object.entries(temporaryFailures)) {
		test(`tries again after ${name}`, async ({ page, open, popover, wikipedia }) => {
			const link = page.getByRole("link", { name: "Cat" });
			wikipedia.reply(summaryUrl("Cat"), failure);
			await open(cat);
			await link.hover();
			await expect.poll(() => wikipedia.count(summaryUrl("Cat"))).toBe(1);
			await movePointerAway(page);
			await expect(popover).toBeHidden();

			wikipedia.addArticle("Cat");
			await link.hover();
			await expect(popover).toBeVisible();
			expect(wikipedia.count(summaryUrl("Cat"))).toBe(2);
		});
	}

	test("doesn't ask again for a missing article", async ({ page, open, popover, wikipedia }) => {
		await open('<a href="https://en.wikipedia.org/wiki/Missing">Missing</a>');

		for (let visit = 0; visit < 2; visit++) {
			await page.getByRole("link", { name: "Missing" }).hover();
			await page.waitForTimeout(pastHoverDelay);
			await expect(popover).toBeHidden();
			await movePointerAway(page);
		}

		expect(wikipedia.count(summaryUrl("Missing"))).toBe(1);
	});

	test("retries only the image if only the image failed", async ({ page, open, popover, wikipedia }) => {
		const link = page.getByRole("link", { name: "Turing" });
		wikipedia.reply(imageUrl("Alan_Turing"), { failure: "error" });
		await open(turing);
		await link.hover();
		await expect(popover).toBeVisible();
		await expect(popover.locator("img")).toBeHidden();
		await movePointerAway(page);

		wikipedia.addArticle("Alan_Turing", { image: true });
		await link.hover();
		await expect(popover.locator("img")).toHaveAttribute("src", /^data:/);
		expect(wikipedia.count(summaryUrl("Alan_Turing"))).toBe(1);
		expect(wikipedia.count(imageUrl("Alan_Turing"))).toBe(2);
	});
});

test.describe("content security policy", () => {
	test("shows the image on a strict site that allows data URLs", async ({ page, open, popover }) => {
		await open(turing, "default-src 'none'; img-src data:");
		await page.getByRole("link", { name: "Turing" }).hover();

		await expect(popover.locator("strong")).toHaveText("Alan Turing");
		await expect(popover.locator("img")).toHaveJSProperty("naturalWidth", 330);
	});

	test("falls back to text if the site blocks all images", async ({ page, open, popover }) => {
		await open(turing, "default-src 'none'");
		await page.getByRole("link", { name: "Turing" }).hover();

		await expect(popover.locator("p")).toHaveText("English mathematician.");
		await expect(popover.locator("img")).toBeHidden();
	});
});

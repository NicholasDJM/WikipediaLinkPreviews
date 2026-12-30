import { readFileSync } from "node:fs";
import path from "node:path";
import { test as base, type Locator, type Page } from "@playwright/test";

const userscript = readFileSync(path.join(import.meta.dirname, "../src/wikipedia-link-preview.user.js"), "utf8");
const allowedHosts = [...userscript.matchAll(/^\/\/ @connect\s+(\S+)/gm)].map(match => match[1]);

/** Reads a value from the userscript's header, like a userscript manager does. */
function readHeader(key: string) {
	const value = new RegExp(String.raw`^// @${key}\s+(.+?)\s*$`, "m").exec(userscript)?.[1];
	if (!value) throw new Error(`The userscript has no @${key}`);
	return value;
}

export const script = {
	name: readHeader("name"),
	version: readHeader("version"),
	namespace: readHeader("namespace")
};

export const siteUrl = "https://site.test/";

type Failure = "error" | "timeout";

type Reply =
	| { failure: Failure }
	| { status: number; type: string; body: string };

type PendingReply = Reply & {
	/** Holds the reply back until this resolves. */
	after?: Promise<void>;
};

declare global {
	function fakeWikipediaRequest(url: string, headers: Tampermonkey.RequestHeaders): Promise<Reply>;
}

interface ArticleOptions {
	host?: string;
	text?: string;
	image?: boolean;
}

export function summaryUrl(title: string, host = "en.wikipedia.org") {
	return `https://${host}/api/rest_v1/page/summary/${title}`;
}

export function imageUrl(title: string) {
	return `https://thumb.wikimedia.org/${title}.svg`;
}

/** Stands in for Wikipedia, and records what the userscript asks for. */
export class FakeWikipedia {
	readonly requests: string[] = [];
	/** The headers of each request, in the same order. */
	readonly headers: Tampermonkey.RequestHeaders[] = [];
	readonly #replies = new Map<string, PendingReply>();

	addArticle(title: string, { host, text = `Summary of ${title}.`, image = false }: ArticleOptions = {}) {
		const thumbnail = image ? { source: imageUrl(title), width: 330, height: 440 } : undefined;

		this.reply(summaryUrl(title, host), {
			status: 200,
			type: "application/json",
			body: JSON.stringify({ extract: text, thumbnail })
		});

		if (image) {
			this.reply(imageUrl(title), {
				status: 200,
				type: "image/svg+xml",
				body: '<svg xmlns="http://www.w3.org/2000/svg" width="330" height="440"><rect width="100%" height="100%" fill="steelblue"/></svg>'
			});
		}
	}

	reply(url: string, reply: PendingReply) {
		this.#replies.set(url, reply);
	}

	/** Holds back the reply for a URL until the returned function is called. */
	hold(url: string) {
		const reply = this.#replies.get(url);
		if (!reply) throw new Error(`No reply set for ${url}`);

		const { promise, resolve } = Promise.withResolvers<void>();
		this.reply(url, { ...reply, after: promise });
		return resolve;
	}

	count(url: string) {
		return this.requests.filter(request => request === url).length;
	}

	async handle(url: string, headers: Tampermonkey.RequestHeaders): Promise<Reply> {
		this.requests.push(url);
		this.headers.push(headers);

		// Userscript managers refuse hosts that aren't listed in @connect.
		const { hostname } = new URL(url);
		if (allowedHosts.every(host => hostname !== host && !hostname.endsWith(`.${host}`))) {
			return { failure: "error" };
		}

		const { after, ...reply } = this.#replies.get(url) ?? { status: 404, type: "text/plain", body: "" };
		await after;
		return reply;
	}
}

/** Provides GM_info and GM_xmlhttpRequest in the page, the latter backed by FakeWikipedia. */
function installUserscriptApi(scriptInfo: typeof script) {
	async function request(details: Tampermonkey.Request) {
		if (typeof details.url !== "string") throw new TypeError("Expected the URL to be a string");

		const reply = await globalThis.fakeWikipediaRequest(details.url, details.headers ?? {});

		if ("failure" in reply) {
			if (reply.failure === "timeout") {
				details.ontimeout?.();
			} else {
				const error = { error: "Request failed" } as Tampermonkey.ErrorResponse;
				details.onerror?.call(error, error);
			}
			return;
		}

		const { status, type, body } = reply;
		let data: unknown = null;

		if (details.responseType === "blob") data = new Blob([body], { type });
		else if (type === "application/json") data = JSON.parse(body);

		// Only the parts of the response that the userscript reads.
		const response = { status, response: data } as Tampermonkey.Response<object>;
		details.onload?.call(response, response);
	}

	Object.assign(globalThis, { GM_info: { script: scriptInfo }, GM_xmlhttpRequest: request });
}

interface Fixtures {
	wikipedia: FakeWikipedia;
	popover: Locator;
	/** Opens a page with the given body, with the userscript running on it. */
	open: (body: string, csp?: string) => Promise<void>;
}

export const test = base.extend<Fixtures>({
	// eslint-disable-next-line no-empty-pattern -- Playwright requires destructuring here.
	wikipedia: async ({}, use) => {
		await use(new FakeWikipedia());
	},

	popover: async ({ page }, use) => {
		await use(page.locator("#wikipedia-preview-popover"));
	},

	open: async ({ page, wikipedia }, use) => {
		// Keep the tests offline.
		await page.route("**/*", route => route.abort());

		await page.exposeFunction("fakeWikipediaRequest", wikipedia.handle.bind(wikipedia));
		await page.addInitScript(installUserscriptApi, script);
		// Init scripts run before the page exists, but userscripts run after it loads.
		await page.addInitScript({
			content: `document.addEventListener("DOMContentLoaded", () => {\n${userscript}\n});`
		});

		await use(async (body, csp) => {
			await page.route(siteUrl, route => route.fulfill({
				contentType: "text/html; charset=utf-8",
				headers: csp ? { "Content-Security-Policy": csp } : {},
				body: `<!doctype html><title>Test site</title><body style="margin: 40px">${body}</body>`
			}));
			await page.goto(siteUrl);
		});
	}
});

/** Moves the pointer to an empty corner of the page. */
export async function movePointerAway(page: Page) {
	await page.mouse.move(1, 1);
}

export { expect } from "@playwright/test";

// ==UserScript==
// @name         Wikipedia link preview
// @namespace    https://github.com/NicholasDJM/WikipediaLinkPreviews
// @version      1.0.0
// @updateURL    https://github.com/NicholasDJM/WikipediaLinkPreviews/releases/latest/download/wikipedia-link-preview.meta.js
// @downloadURL  https://github.com/NicholasDJM/WikipediaLinkPreviews/releases/latest/download/wikipedia-link-preview.user.js
// @description  Shows link previews on all Wikipedia links.
// @author       Nicholas Miller
// @match        *://*/*
// @exclude      *://*.wikipedia.org/*
// @icon         https://icons.duckduckgo.com/ip2/wikipedia.org.ico
// @grant        GM_xmlhttpRequest
// @connect      wikipedia.org
// @connect      wikimedia.org
// ==/UserScript==

{
	/**
	 * @typedef {Object} Thumbnail
	 * @property {string} source
	 * @property {number} width
	 * @property {number} height
	 */

	/**
	 * @typedef {Object} Article
	 * @property {string} text
	 * @property {Thumbnail | null} thumbnail
	 */

	/** @type {Map<string, Promise<Article | null>>} */
	const cache = new Map();
	/** @type {Map<string, Promise<string | null>>} */
	const imageCache = new Map();
	const updateEventEnum = "wikipedia-preview:update";
	const hideEventEnum = "wikipedia-preview:hide";
	/** How long the pointer must rest on a link before its preview loads, in milliseconds. */
	const hoverDelay = 300;

	const { name, version, namespace } = GM_info.script;
	/**
	 * Identifies the script to Wikimedia, using the details in the header above.
	 *
	 * @see {@link https://foundation.wikimedia.org/wiki/Policy:Wikimedia_Foundation_User-Agent_Policy}
	 */
	const userAgent = `${name.replaceAll(" ", "-")}/${version} (${namespace})`;

	/** A failure that may not happen again, such as a dropped connection. */
	class TemporaryError extends Error {}

	/**
	 * The link whose preview is currently showing.
	 *
	 * @type {HTMLAnchorElement | null}
	 */
	let activeLink = null;

	/**
	 * Returns whether an anchor points to a Wikipedia article.
	 *
	 * @param {Element} element
	 * @returns {element is HTMLAnchorElement}
	 */
	function isWikipediaArticleLink(element) {
		if (!(element instanceof HTMLAnchorElement)) return false;

		try {
			const url = new URL(element.href, location.href);

			return (
				/(^|\.)wikipedia\.org$/i.test(url.hostname) &&
				url.pathname.startsWith("/wiki/") &&
				!url.pathname.includes(":")
			);
		} catch {
			return false;
		}
	}

	/**
	 * Requests a URL through the userscript manager, which isn't subject to the
	 * page's content security policy.
	 *
	 * @param {string} url
	 * @param {"json" | "blob"} responseType
	 * @returns {Promise<unknown>}
	 */
	function request(url, responseType) {
		return new Promise((resolve, reject) => {
			GM_xmlhttpRequest({
				method: "GET",
				url,
				responseType,
				headers: { "Api-User-Agent": userAgent },
				// Don't send the user's Wikipedia cookies.
				anonymous: true,
				timeout: 10_000,
				onload({ status, response }) {
					if (status >= 200 && status < 300) {
						resolve(response);
					} else if (status === 429 || status >= 500) {
						// Rate limits and server errors usually clear up.
						reject(new TemporaryError(`HTTP ${status}`));
					} else {
						reject(new Error(`HTTP ${status}`));
					}
				},
				onerror: () => reject(new TemporaryError("Request failed")),
				ontimeout: () => reject(new TemporaryError("Request timed out")),
				onabort: () => reject(new TemporaryError("Request aborted"))
			});
		});
	}

	/**
	 * Gets a value from a cache, loading it if needed. Temporary failures aren't
	 * kept, so the next call tries again.
	 *
	 * @template T
	 * @param {Map<string, Promise<T | null>>} store
	 * @param {string} key
	 * @param {() => Promise<T | null>} load
	 * @returns {Promise<T | null>} The value, or null if unavailable.
	 */
	function getCached(store, key, load) {
		const cached = store.get(key);
		if (cached) return cached;

		const pending = (async () => {
			try {
				return await load();
			} catch (error) {
				if (error instanceof TemporaryError) store.delete(key);
				console.error(`Could not load Wikipedia preview (${key}):`, error);
				return null;
			}
		})();

		store.set(key, pending);
		return pending;
	}

	/**
	 * Returns whether a value from the API is a usable thumbnail.
	 *
	 * @param {unknown} value
	 * @returns {value is Thumbnail}
	 */
	function isThumbnail(value) {
		return (
			typeof value === "object" && value !== null &&
			"source" in value && typeof value.source === "string" &&
			"width" in value && typeof value.width === "number" && value.width > 0 &&
			"height" in value && typeof value.height === "number" && value.height > 0
		);
	}

	/**
	 * Fetches an image as a data URL. Many sites' content security policies block
	 * images from Wikimedia, but allow data URLs.
	 *
	 * @param {string} source
	 * @returns {Promise<string | null>} The data URL, or null if unavailable.
	 */
	async function fetchImage(source) {
		const blob = /** @type {Blob} */ (await request(source, "blob"));

		return new Promise((resolve, reject) => {
			const reader = new FileReader();
			reader.addEventListener("load", () => resolve(typeof reader.result === "string" ? reader.result : null));
			reader.addEventListener("error", () => reject(new Error("Could not read image", { cause: reader.error })));
			reader.readAsDataURL(blob);
		});
	}

	/**
	 * Fetches the REST API summary from the Wikipedia edition in the link's URL.
	 * Its thumbnail is a smaller copy of the article's og:image, so there's no need
	 * to download the whole article to find that.
	 *
	 * The endpoint is `/page/summary/{title}` from the Wikimedia REST API, which
	 * Wikimedia marks as stable and recommends for link previews.
	 *
	 * @see {@link https://www.mediawiki.org/wiki/Wikimedia_REST_API} API overview
	 * @see {@link https://www.mediawiki.org/wiki/Page_Content_Service#/page/summary} Endpoint details
	 * @see {@link https://en.wikipedia.org/api/rest_v1/} Interactive reference
	 *
	 * @param {HTMLAnchorElement} link
	 * @returns {Promise<Article | null>} The article, or null if unavailable.
	 */
	async function fetchArticle(link) {
		const url = new URL(link.href);
		const title = decodeURIComponent(url.pathname.slice("/wiki/".length));
		// Always use HTTPS, so http:// links aren't blocked as mixed content.
		const apiUrl = new URL(
			`/api/rest_v1/page/summary/${encodeURIComponent(title)}`,
			`https://${url.hostname}`
		);

		const data = await request(apiUrl.href, "json");

		if (typeof data !== "object" || data === null) return null;
		if (!("extract" in data) || typeof data.extract !== "string" || !data.extract) return null;

		return {
			text: data.extract,
			thumbnail: "thumbnail" in data && isThumbnail(data.thumbnail) ? data.thumbnail : null
		};
	}

	/**
	 * Gets a readable article title from a Wikipedia URL.
	 *
	 * @param {HTMLAnchorElement} link
	 * @returns {string}
	 */
	function getArticleTitle(link) {
		const url = new URL(link.href);
		const encodedTitle = url.pathname.slice("/wiki/".length);

		try {
			return decodeURIComponent(encodedTitle).replaceAll("_", " ");
		} catch {
			return encodedTitle.replaceAll("_", " ");
		}
	}

	/**
	 * @typedef {Object} PreviewUpdate
	 * @property {string} title
	 * @property {string} text
	 * @property {Thumbnail | null} thumbnail
	 * @property {HTMLAnchorElement} anchor
	 */

	/**
	 * Returns whether an event carries a preview update.
	 *
	 * @param {Event} event
	 * @returns {event is CustomEvent<PreviewUpdate>}
	 */
	function isPreviewUpdate(event) {
		return event instanceof CustomEvent && event.type === updateEventEnum;
	}

	/**
	 * Creates the popover and listens for preview update and hide events.
	 *
	 * @returns {void}
	 */
	function createPopover() {
		const gap = 8;
		const maxImageHeight = 200;
		const popover = document.createElement("div");
		popover.id = "wikipedia-preview-popover";
		// "manual" avoids closing the page's own popovers when a preview opens.
		popover.setAttribute("popover", "manual");
		// Browsers center popovers by default, so reset inset and margin.
		Object.assign(popover.style, {
			position: "fixed",
			inset: "auto",
			margin: "0",
			maxWidth: "min(360px, calc(100vw - 16px))",
			boxSizing: "border-box",
			pointerEvents: "none"
		});

		const title = document.createElement("strong");
		const paragraph = document.createElement("p");

		// The frame reserves space, so the popover doesn't jump when the image loads.
		const imageFrame = document.createElement("div");
		Object.assign(imageFrame.style, { display: "none", maxWidth: "100%", margin: "0 auto 8px" });

		const image = document.createElement("img");
		image.alt = "";
		Object.assign(image.style, {
			display: "block",
			width: "100%",
			height: "100%",
			maxWidth: "none",
			maxHeight: "none",
			margin: "0",
			objectFit: "contain"
		});
		image.addEventListener("error", hideImage);

		imageFrame.append(image);
		popover.append(imageFrame, title, paragraph);
		document.body.append(popover);

		/**
		 * Removes the image and the space reserved for it.
		 *
		 * @returns {void}
		 */
		function hideImage() {
			imageFrame.style.display = "none";
			if (activeLink) positionPopover(activeLink);
		}

		/**
		 * Reserves space for an article's image, then loads it.
		 *
		 * @param {Thumbnail} thumbnail
		 * @param {HTMLAnchorElement} anchor
		 * @returns {Promise<void>}
		 */
		async function showImage({ source, width, height }, anchor) {
			const scale = Math.min(1, maxImageHeight / height);
			imageFrame.style.width = `${width * scale}px`;
			imageFrame.style.aspectRatio = `${width} / ${height}`;
			imageFrame.style.display = "block";

			const src = await getCached(imageCache, source, () => fetchImage(source));

			// Another preview may have opened while the image loaded.
			if (activeLink !== anchor) return;

			if (src) {
				image.src = src;
			} else {
				hideImage();
			}
		}

		/**
		 * Places the popover below the link, or above it if there's no room.
		 *
		 * @param {HTMLAnchorElement} anchor
		 * @returns {void}
		 */
		function positionPopover(anchor) {
			const rect = anchor.getBoundingClientRect();
			const { offsetWidth: width, offsetHeight: height } = popover;
			const maxLeft = document.documentElement.clientWidth - width - gap;
			const below = rect.bottom + gap;
			const above = rect.top - height - gap;
			const top = below + height > window.innerHeight && above >= 0 ? above : below;

			popover.style.left = `${Math.max(gap, Math.min(rect.left, maxLeft))}px`;
			popover.style.top = `${top}px`;
		}

		/**
		 * Updates and displays the popover in response to a preview event.
		 *
		 * @param {Event} event
		 * @returns {void}
		 */
		function handlePreviewUpdate(event) {
			if (!isPreviewUpdate(event)) return;

			const { title: articleTitle, text, thumbnail, anchor } = event.detail;

			if (!(anchor instanceof HTMLAnchorElement) || !anchor.isConnected) return;

			activeLink = anchor;
			title.textContent = articleTitle;
			paragraph.textContent = text;

			// Clear the previous article's image.
			image.removeAttribute("src");
			imageFrame.style.display = "none";
			if (thumbnail) void showImage(thumbnail, anchor);

			if (!popover.matches(":popover-open")) {
				popover.showPopover();
			}

			// The popover only has a size once it's visible.
			positionPopover(anchor);
		}

		/**
		 * Hides the popover.
		 *
		 * @returns {void}
		 */
		function handlePreviewHide() {
			activeLink = null;

			if (popover.matches(":popover-open")) {
				popover.hidePopover();
			}
		}

		/**
		 * Keeps the popover next to its link when the page moves.
		 *
		 * @returns {void}
		 */
		function handleViewportChange() {
			if (activeLink) positionPopover(activeLink);
		}

		document.addEventListener(updateEventEnum, handlePreviewUpdate);
		document.addEventListener(hideEventEnum, handlePreviewHide);
		document.addEventListener("keydown", event => {
			if (event.key === "Escape") handlePreviewHide();
		});

		// Scroll events don't bubble, so capture them to include nested scrollers.
		document.addEventListener("scroll", handleViewportChange, { capture: true, passive: true });
		window.addEventListener("resize", handleViewportChange);
	}

	/**
	 * Adds preview behavior to a Wikipedia article link.
	 *
	 * @param {HTMLAnchorElement} link
	 * @returns {void}
	 */
	function prepareLink(link) {
	  if (link.dataset.previewReady) return;

	  link.dataset.previewReady = "true";

	  /**
	   * Loads the summary, then shows it if the link still has the given state.
	   *
	   * @param {":hover" | ":focus-visible"} state
	   * @returns {Promise<void>}
	   */
	  async function showPreview(state) {
		const article = await getCached(cache, link.href, () => fetchArticle(link));

		// The pointer or focus may have left the link while the summary loaded.
		if (!article || !link.isConnected || !link.matches(state)) return;

		document.dispatchEvent(
			new CustomEvent(updateEventEnum, {
				detail: {
					title: getArticleTitle(link),
					text: article.text,
					thumbnail: article.thumbnail,
					anchor: link
				}
			})
		);
	  }

	  /**
	   * Hides this link's preview, unless the link still has the given state.
	   *
	   * @param {":hover" | ":focus-visible"} state
	   * @returns {void}
	   */
	  function hidePreview(state) {
		// Another link's preview may have replaced this one.
		if (activeLink !== link || link.matches(state)) return;

		document.dispatchEvent(new CustomEvent(hideEventEnum));
	  }

	  /** @type {number | undefined} */
	  let hoverTimer;

	  link.addEventListener("mouseenter", () => {
		clearTimeout(hoverTimer);
		hoverTimer = setTimeout(() => showPreview(":hover"), hoverDelay);
	  });
	  link.addEventListener("mouseleave", () => {
		clearTimeout(hoverTimer);
		hidePreview(":focus-visible");
	  });

	  // :focus-visible ignores focus that comes from a mouse click.
	  link.addEventListener("focus", () => {
		if (link.matches(":focus-visible")) void showPreview(":focus-visible");
	  });
	  link.addEventListener("blur", () => hidePreview(":hover"));
	}

	/**
	 * Finds Wikipedia links in a node and its descendants, then prepares them.
	 *
	 * @param {Node} node
	 * @returns {void}
	 */
	function scan(node) {
	  if (!(node instanceof Element)) return;

	  for (const element of [node, ...node.querySelectorAll("a[href]")]) {
		if (isWikipediaArticleLink(element)) prepareLink(element);
	  }
	}

	/**
	 * Processes added nodes reported by the mutation observer.
	 *
	 * @param {MutationRecord[]} records
	 * @returns {void}
	 */
	function handleMutations(records) {
	  for (const record of records) {
		for (const node of record.addedNodes) {
		  scan(node);
		}
	  }

	  // A link removed while hovered or focused may never fire mouseleave or blur.
	  if (activeLink && !activeLink.isConnected) {
		document.dispatchEvent(new CustomEvent(hideEventEnum));
	  }
	}

	createPopover();

	// Prepare links that are already on the page.
	scan(document.body);

	const observer = new MutationObserver(handleMutations);

	observer.observe(document.body, {
	  childList: true,
	  subtree: true
	});

}
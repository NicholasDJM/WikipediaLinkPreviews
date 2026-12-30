import js from "@eslint/js";
import { defineConfig } from "eslint/config";
import compat from "eslint-plugin-compat";
import pluginESx from "eslint-plugin-es-x";
import sonarjs from "eslint-plugin-sonarjs";
import unicorn from "eslint-plugin-unicorn";
import userscripts from "eslint-plugin-userscripts";
import globals from "globals";
import tseslint from "typescript-eslint";

export default defineConfig([
	{
		ignores: ["eslint.config.js", "playwright.config.ts"],
	},
	{
		languageOptions: {
			globals: globals.browser,
			parserOptions: {
				projectService: true,
				tsconfigRootDir: import.meta.dirname,
			},
		},
		extends: [
			js.configs.recommended,
			tseslint.configs.recommendedTypeChecked,
			tseslint.configs.stylisticTypeChecked,
			unicorn.configs.unopinionated,
			sonarjs.configs.recommended,
			pluginESx.configs["no-new-in-esnext"],
			compat.configs["flat/recommended"],
		],
	},
	{
		files: ["**/*.user.js"],
		languageOptions: {
			globals: globals.greasemonkey,
		},
		extends: [
			{
				...userscripts.configs.recommended,
				plugins: {
					userscripts: {
						rules: userscripts.rules,
					},
				},
			},
		],
		settings: {
			userscriptVersions: {
				tampermonkey: "*",
			},
		},
	},
	{
		files: ["tests/**/*.ts"],
		rules: {
			// Checking that nothing happens means waiting for a set time.
			"sonarjs/no-fixed-wait-in-tests": "off",
		},
	},
]);

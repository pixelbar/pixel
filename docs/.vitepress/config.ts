import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitepress";
import { escapeMustache } from "./markdown/escape-mustache";
import { mermaidFence } from "./markdown/mermaid";
import { repoLinks } from "./markdown/repo-links";
import { pixelDark, pixelLight } from "./theme/shiki";

const REPO = "https://github.com/pixelbar/pixel";
const docsDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const repoRoot = resolve(docsDir, "..");

/** Pixel's own version, shown in the nav. The site still builds without it. */
function pixelVersion(): string | undefined {
	try {
		const pkg = JSON.parse(readFileSync(resolve(repoRoot, "package.json"), "utf8"));
		return typeof pkg.version === "string" ? pkg.version : undefined;
	} catch {
		return undefined;
	}
}
const version = pixelVersion();

/**
 * Where the site is served from. GitHub Pages serves a project site under
 * /<repo>/, so the Pages workflow sets DOCS_BASE; locally it's the root.
 */
const base = normaliseBase(process.env.DOCS_BASE);
function normaliseBase(value: string | undefined): string {
	const trimmed = (value ?? "").replace(/^\/+|\/+$/g, "");
	return trimmed ? `/${trimmed}/` : "/";
}

/**
 * The maintainer docs stay where they are in `docs/` (AGENTS.md and the README link
 * to them there) and are served under /maintainers/ on the site.
 */
const MAINTAINER_DOCS = [
	"architecture",
	"identity-and-access",
	"infra",
	"home-assistant",
	"runbook",
	"discord-command-visibility",
	"discord-components",
];

/**
 * Where a docs page is served: the maintainer docs and ADRs are rewritten under
 * /maintainers/, everything else is where it is. `file` is relative to docs/, e.g. `runbook.md`.
 */
function siteRoute(file: string): string {
	const rewritten = MAINTAINER_DOCS.includes(file.replace(/\.md$/, ""))
		? `maintainers/${file}`
		: file.startsWith("adr/")
			? `maintainers/${file}`
			: file;
	const route = rewritten.replace(/(^|\/)index\.md$/, "$1").replace(/\.md$/, "");
	return `/${route}`;
}

export default defineConfig({
	base,
	lang: "en",
	title: "Pixel",
	titleTemplate: ":title · Pixel",
	description: "Pixel is the assistant bot for the Pixelbar hackerspace in Rotterdam.",
	cleanUrls: true,
	// Notes for people and agents working on the site, not pages.
	srcExclude: ["AGENTS.md"],
	lastUpdated: true,
	// Follow the system on the first visit, then remember the person's choice.
	appearance: true,

	rewrites: {
		...Object.fromEntries(MAINTAINER_DOCS.map((name) => [`${name}.md`, `maintainers/${name}.md`])),
		"adr/:file": "maintainers/adr/:file",
	},

	head: [
		["link", { rel: "icon", type: "image/png", href: `${base}favicon.png` }],
		["link", { rel: "apple-touch-icon", href: `${base}apple-touch-icon.png` }],
		["meta", { name: "theme-color", content: "#06060b" }],
		["meta", { property: "og:type", content: "website" }],
		["meta", { property: "og:title", content: "Pixel" }],
		[
			"meta",
			{ property: "og:description", content: "The assistant bot for the Pixelbar hackerspace." },
		],
		["meta", { property: "og:image", content: `${base}pixel-mark.png` }],
	],

	markdown: {
		theme: { light: pixelLight, dark: pixelDark },
		config(md) {
			md.use(escapeMustache);
			md.use(mermaidFence);
			md.use(repoLinks, { repo: REPO, repoRoot, docsDir, sitePath: siteRoute });
		},
	},

	vite: {
		// Mermaid is big, but it's split out and only loaded on pages with a diagram.
		build: { chunkSizeWarningLimit: 1600 },
		// `just docs-tailnet-dev` proxies the dev server through `tailscale serve`, which
		// keeps the *.ts.net Host. Only machines on the tailnet can reach those names.
		server: { allowedHosts: [".ts.net"] },
	},

	themeConfig: {
		// The original logo on its black tile in dark; its light version printed on paper in light.
		logo: { light: "/pixel-mark-light-96.png", dark: "/pixel-mark-96.png", alt: "" },
		siteTitle: "Pixel",

		nav: [
			{ text: "Guide", link: "/guide/", activeMatch: "^/guide/" },
			{ text: "Commands", link: "/commands" },
			{ text: "Privacy", link: "/privacy" },
			{ text: "Maintainers", link: "/maintainers/", activeMatch: "^/maintainers/" },
			...(version ? [{ text: `v${version}`, link: `${REPO}/blob/main/CHANGELOG.md` }] : []),
		],

		sidebar: {
			"/maintainers/": [
				{
					text: "Maintainers",
					items: [
						{ text: "Overview", link: "/maintainers/" },
						{ text: "Architecture", link: "/maintainers/architecture" },
						{ text: "Identity and access", link: "/maintainers/identity-and-access" },
						{ text: "Infrastructure", link: "/maintainers/infra" },
						{ text: "Home Assistant", link: "/maintainers/home-assistant" },
						{ text: "Operations runbook", link: "/maintainers/runbook" },
						{ text: "Hiding commands in Discord", link: "/maintainers/discord-command-visibility" },
						{ text: "Discord components", link: "/maintainers/discord-components" },
					],
				},
				{
					text: "Decisions",
					collapsed: false,
					items: [
						{
							text: "0001 · Ports and adapters",
							link: "/maintainers/adr/0001-ports-and-adapters",
						},
						{
							text: "0002 · YAML access lists",
							link: "/maintainers/adr/0002-yaml-access-lists",
						},
						{ text: "0003 · No database", link: "/maintainers/adr/0003-no-database" },
						{
							text: "0004 · Azure Container Apps",
							link: "/maintainers/adr/0004-azure-container-apps",
						},
						{ text: "0005 · Sentry and pino", link: "/maintainers/adr/0005-sentry-and-pino" },
						{
							text: "0008 · Terraform bootstrap",
							link: "/maintainers/adr/0008-terraform-bootstrap",
						},
						{ text: "0009 · Container Apps dev", link: "/maintainers/adr/0009-container-apps-dev" },
						{ text: "0010 · Temporary GHCR CD", link: "/maintainers/adr/0010-ghcr-cd" },
						{ text: "0011 · Home Assistant", link: "/maintainers/adr/0011-home-assistant" },
						{ text: "0012 · Prod environment", link: "/maintainers/adr/0012-prod-environment" },
						{ text: "0013 · Release workflow", link: "/maintainers/adr/0013-release-workflow" },
						{
							text: "0014 · Release registers commands",
							link: "/maintainers/adr/0014-release-registers-commands",
						},
						{ text: "0015 · Secrets manifest", link: "/maintainers/adr/0015-secrets-manifest" },
						{ text: "0016 · Secrets sync", link: "/maintainers/adr/0016-secrets-sync" },
						{
							text: "0017 · One writer for app secrets",
							link: "/maintainers/adr/0017-one-writer-for-app-secrets",
						},
						{
							text: "0018 · Deploy dev workflow",
							link: "/maintainers/adr/0018-deploy-dev-workflow",
						},
						{
							text: "0019 · Level capabilities",
							link: "/maintainers/adr/0019-level-capabilities",
						},
						{ text: "0020 · Two-way role sync", link: "/maintainers/adr/0020-two-way-role-sync" },
						{ text: "0021 · Parking files", link: "/maintainers/adr/0021-parking-files" },
						{ text: "0022 · OpenR doors", link: "/maintainers/adr/0022-openr-doors" },
						{
							text: "0023 · Components and actions",
							link: "/maintainers/adr/0023-components-and-actions",
						},
						{
							text: "0024 · Capability revocation",
							link: "/maintainers/adr/0024-capability-revocation",
						},
						{
							text: "0025 · Attendance poll buttons",
							link: "/maintainers/adr/0025-attendance-poll-buttons",
						},
						{ text: "0027 · Single instance", link: "/maintainers/adr/0027-single-instance" },
					],
				},
			],
			"/": [
				{
					text: "Guide",
					items: [
						{ text: "Getting started", link: "/guide/" },
						{ text: "Tiers and capabilities", link: "/guide/tiers" },
					],
				},
				{
					text: "Reference",
					items: [
						{ text: "Commands", link: "/commands" },
						{ text: "Privacy notice", link: "/privacy" },
					],
				},
			],
		},

		outline: { level: [2, 3], label: "On this page" },
		search: { provider: "local" },
		socialLinks: [{ icon: "github", link: REPO }],
		editLink: {
			pattern: `${REPO}/edit/main/docs/:path`,
			text: "Edit this page on GitHub",
		},
		docFooter: { prev: "Previous", next: "Next" },
		footer: {
			message: 'A <a href="https://pixelbar.nl">Pixelbar</a> community project.',
			copyright: "Pixelbar hackerspace, Rotterdam",
		},
	},
});

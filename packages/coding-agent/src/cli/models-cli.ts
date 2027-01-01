/**
 * `omp models` — list (`ls`, default), search (`find <substring>`), `refresh` available models,
 * and show resolved role assignments (`roles`). `ls`/`find`/`roles` use the cache when fresh
 * (`online-if-uncached`); only `refresh` forces the network (`online`), the supported replacement
 * for deleting `~/.omp/models.db` when the 24h cache lags.
 */
import type { Api, Model } from "@oh-my-pi/pi-ai";
import { sendsImageInputOnWire } from "@oh-my-pi/pi-ai/providers/vision-guard";
import { providerDisplayName } from "@oh-my-pi/pi-catalog/compat/auth";
import { getEffectiveTokenCost, getModelPricingStatus } from "@oh-my-pi/pi-catalog/models";
import { getSupportedEfforts } from "@oh-my-pi/pi-catalog/model-thinking";
import { type ModelKind, modelKind } from "@oh-my-pi/pi-catalog/types";
import { formatNumber, getProjectDir, isRecord } from "@oh-my-pi/pi-utils";
import chalk from "@oh-my-pi/pi-utils/chalk";
import type { ConfigError } from "../config/config-file";
import { ModelRegistry } from "../config/model-registry";
import { SKIPPED_MODELS_CONFIG_ENTRIES_STAGE } from "../config/models-config";
import { setCommandConfigValuesEnabled } from "../config/resolve-config-value";
import { Settings } from "../config/settings";
import { discoverAndLoadExtensions, ExtensionRunner, emitSessionShutdownEvent } from "../extensibility/extensions";
import { cfgDisabledExtensions, cfgExtensions } from "../extensibility/settings";
import { createModelBrowserSource } from "../modes/model-browser-source";
import { type ModelBrowserRegistry, resolveRoleAssignments } from "../modes/view-model/overlays/model-browser";
import { discoverSessionAuthStorage as discoverAuthStorage } from "../session/auth-broker-config";
import { SessionManager } from "../session/session-manager";
import { EventBus } from "../utils/event-bus";

export type ModelsListAction = "ls" | "find" | "refresh";
export type ModelsAction = ModelsListAction | "roles";

export interface ModelsCommandArgs {
	action: ModelsAction;
	/** Search substring for `find`, or optional filter for `ls`. */
	pattern?: string;
	flags: {
		json?: boolean;
		/** Catalog kind to list; defaults to chat models. */
		kind?: ModelKind | "all";
		/** CLI `-e <path>` extension paths to load before listing (issue #905). */
		extensions?: string[];
		/** Skip extension discovery; only load explicit `extensions`. */
		noExtensions?: boolean;
		/** Extra `config.yml` overlays to apply for this invocation. */
		config?: string[];
	};
}

/** Action keywords; any other first token (e.g. `openai-codex`) filters the `ls` view, so `omp models <provider>` works. */
const KNOWN_ACTIONS: Record<string, ModelsAction> = {
	ls: "ls",
	list: "ls",
	find: "find",
	refresh: "refresh",
	roles: "roles",
};

/** Resolve the two positional args into an action + filter (provider names fall through to `ls`). */
export function resolveModelsArgs(
	first: string | undefined,
	second: string | undefined,
): { action: ModelsAction; pattern: string | undefined } {
	const known = first === undefined ? undefined : KNOWN_ACTIONS[first];
	return known ? { action: known, pattern: second } : { action: "ls", pattern: first };
}

function writeLine(line = ""): void {
	process.stdout.write(`${line}\n`);
}

function formatLimit(n: number | null): string {
	return n === null ? "-" : formatNumber(n);
}

function byProviderThenId(left: Model<Api>, right: Model<Api>): number {
	return left.provider.localeCompare(right.provider) || left.id.localeCompare(right.id);
}

/** One `--json` row; `compat` holds sparse overrides in force with `extraBody` values redacted, null when none. */
function toModelJson(model: Model<Api>) {
	// Scalar legs report the card in force now, not the one current when the row was built.
	const { input, output, cacheRead, cacheWrite } = getEffectiveTokenCost(model.cost);
	return {
		provider: model.provider,
		kind: modelKind(model),
		id: model.id,
		selector: `${model.provider}/${model.id}`,
		name: model.name,
		contextWindow: model.contextWindow,
		maxTokens: model.maxTokens,
		reasoning: model.reasoning,
		thinking: model.thinking ? getSupportedEfforts(model) : null,
		input: model.input,
		cost: { ...model.cost, input, output, cacheRead, cacheWrite },
		pricingStatus: getModelPricingStatus(model),
		compat: compatOverridesJson(model.compatConfig),
	};
}

/** `extraBody` may carry credentials, so only its keys are reported. */
function compatOverridesJson(config: object | undefined): Record<string, unknown> | null {
	if (!config || !Object.keys(config).length) return null;
	const out = redactCompatBody(config);
	if (isRecord(out.whenThinking)) out.whenThinking = redactCompatBody(out.whenThinking);
	return out;
}

function redactCompatBody(config: object): Record<string, unknown> {
	const out: Record<string, unknown> = { ...config };
	if (isRecord(out.extraBody)) {
		out.extraBody = Object.fromEntries(Object.keys(out.extraBody).map(key => [key, "[redacted]"]));
	}
	return out;
}

const MODEL_COLUMNS: readonly { header: string; right?: boolean }[] = [
	{ header: "model" },
	{ header: "context", right: true },
	{ header: "max-out", right: true },
	{ header: "thinking" },
	{ header: "images" },
	{ header: "audio" },
];

interface TableColumn {
	header: string;
	right?: boolean;
}

/** Box-drawing table of plain-text (ANSI-free) cells; bold header and dim borders are no-ops off a TTY. */
function formatBoxTable(columns: readonly TableColumn[], rows: string[][]): string[] {
	const widths = columns.map((column, index) =>
		Math.max(Bun.stringWidth(column.header), ...rows.map(row => Bun.stringWidth(row[index]!))),
	);
	const bar = chalk.dim("│");
	const rule = (left: string, middle: string, right: string) =>
		chalk.dim(`${left}${widths.map(width => "─".repeat(width + 2)).join(middle)}${right}`);
	const renderRow = (cells: string[], bold: boolean): string => {
		const padded = columns.map((column, index) => {
			const cell = cells[index]!;
			const fill = " ".repeat(Math.max(0, widths[index]! - Bun.stringWidth(cell)));
			const aligned = column.right ? fill + cell : cell + fill;
			return bold ? chalk.bold(aligned) : aligned;
		});
		return `${bar} ${padded.join(` ${bar} `)} ${bar}`;
	};
	return [
		rule("┌", "┬", "┐"),
		renderRow(
			columns.map(column => column.header),
			true,
		),
		rule("├", "┼", "┤"),
		...rows.map(row => renderRow(row, false)),
		rule("└", "┴", "┘"),
	];
}

function boxTable(rows: string[][]): string[] {
	return formatBoxTable(MODEL_COLUMNS, rows);
}

/** The two registry reads the listing performs; structural so rendering needs no full {@link ModelRegistry}. */
export interface ModelsListingSource {
	/** Return models available for the selected catalog kind, or every kind for `all`. */
	getAvailable(kind?: ModelKind | "all"): Model<Api>[];
	getError(): ConfigError | undefined;
}

/** Render `omp models ls`/`find` as one box table per provider, for chat models by default or the requested kind. */
export function renderProviderModels(
	source: ModelsListingSource,
	action: ModelsListAction,
	pattern: string | undefined,
	json: boolean,
	kind: ModelKind | "all" = "chat",
): void {
	const available = source.getAvailable(kind);
	const needle = pattern?.toLowerCase();
	// `ls <provider>` prefers an exact provider match; otherwise (and always for `find`) match by substring.
	const exact = needle && action !== "find" ? available.filter(m => m.provider.toLowerCase() === needle) : [];
	const filtered = !needle
		? available
		: exact.length > 0
			? exact
			: available.filter(
					model =>
						`${model.provider}/${model.id}`.toLowerCase().includes(needle) ||
						model.name.toLowerCase().includes(needle) ||
						providerDisplayName(model.provider).toLowerCase().includes(needle),
				);
	const sorted = filtered.toSorted(byProviderThenId);
	const configError = source.getError();
	const configWarning =
		configError?.other?.stage === SKIPPED_MODELS_CONFIG_ENTRIES_STAGE
			? "Warning: models.yml validation failed — the entries named below were skipped"
			: "Warning: models.yml validation failed — custom providers disabled";

	if (json) {
		if (configError) process.stderr.write(`${configWarning}\n${configError.message}\n`);
		writeLine(JSON.stringify({ models: sorted.map(toModelJson) }));
		return;
	}
	if (configError) {
		writeLine(chalk.yellow(configWarning));
		for (const line of configError.message.split("\n")) writeLine(`  ${line}`);
		writeLine();
	}
	if (available.length === 0) {
		writeLine("No models available. Set API keys in environment variables.");
		return;
	}
	if (filtered.length === 0) {
		writeLine(`No models matching "${pattern}"`);
		return;
	}

	let firstProvider = true;
	for (const [provider, models] of Map.groupBy(sorted, model => model.provider)) {
		if (!firstProvider) writeLine();
		firstProvider = false;
		writeLine(`${chalk.bold.cyan(providerDisplayName(provider))} ${chalk.dim(`(${models.length})`)}`);
		const rows = models.map(model => [
			model.id,
			formatLimit(model.contextWindow),
			formatLimit(model.maxTokens),
			model.thinking ? getSupportedEfforts(model).join(",") : model.reasoning ? "yes" : "-",
			// Wire truth, not the declared `input`: the transport drops image parts for
			// models the catalog marks text-only (`compat.stripImageInput`, #9697).
			sendsImageInputOnWire(model) ? "yes" : "no",
			model.input.includes("audio") ? "yes" : "no",
		]);
		for (const line of boxTable(rows)) writeLine(line);
	}
}

/** How a role's model was determined in this standalone view (no live session). */
export type ModelRoleSource = "configured" | "auto-selected" | "session-dependent" | "unresolved";

/** One role row for `omp models roles`: configured selector, resolved model, and its source. */
export interface ModelRoleSummary {
	role: string;
	/** Configured `modelRoles.<role>` value, when present. */
	configured?: string;
	/** Resolved `provider/id`, when it can be determined without a session. */
	model?: string;
	source: ModelRoleSource;
}

/**
 * Roles whose model is chosen per live session rather than from the catalog:
 * `default` follows the active session model, `plan` keeps the active model
 * while unset, `task` inherits the parent session's model, and `vision` falls
 * back through the default role and the active model before any available
 * vision model.
 */
const SESSION_DEPENDENT_ROLE_IDS: ReadonlySet<string> = new Set(["default", "plan", "task", "vision"]);

/** Resolve every known model role exactly as the `/models` Roles view does. */
export function resolveRoleSummaries(settings: Settings, registry: ModelBrowserRegistry): ModelRoleSummary[] {
	const source = createModelBrowserSource(settings);
	const assignments = resolveRoleAssignments(source, registry.getAll("all"), registry.getAvailable("all"));
	return source.knownRoleIds.map(role => {
		const configured = settings.getModelRole(role)?.trim() || undefined;
		const assignment = assignments[role];
		if (configured) {
			return assignment && !assignment.autoSelected
				? { role, configured, model: `${assignment.model.provider}/${assignment.model.id}`, source: "configured" }
				: { role, configured, source: "unresolved" };
		}
		if (assignment) {
			return { role, source: "auto-selected", model: `${assignment.model.provider}/${assignment.model.id}` };
		}
		return { role, source: SESSION_DEPENDENT_ROLE_IDS.has(role) ? "session-dependent" : "unresolved" };
	});
}

const ROLE_COLUMNS: readonly TableColumn[] = [
	{ header: "role" },
	{ header: "configured" },
	{ header: "model" },
	{ header: "source" },
];

/** Render `omp models roles` as a table or a `--json` document. */
export function renderRoleSummaries(summaries: readonly ModelRoleSummary[], json: boolean): void {
	if (json) {
		writeLine(JSON.stringify({ roles: summaries }));
		return;
	}
	const rows = summaries.map(summary => [
		summary.role,
		summary.configured ?? "-",
		summary.model ?? "-",
		summary.source,
	]);
	for (const line of formatBoxTable(ROLE_COLUMNS, rows)) writeLine(line);
}

interface ModelExtensionOptions {
	modelRegistry: ModelRegistry;
	cwd: string;
	additionalExtensionPaths?: string[];
	settingsExtensions?: string[];
	disabledExtensionIds?: string[];
	disableExtensionDiscovery?: boolean;
}

/** Load extensions and their providers, refresh runtime catalogs, and render after reporting warnings. */
async function runWithModelExtensions(
	options: ModelExtensionOptions & { refresh: boolean },
	render: () => void,
): Promise<void> {
	const { modelRegistry, cwd, additionalExtensionPaths = [] } = options;
	const discover = !options.disableExtensionDiscovery;
	const extensionsResult = await discoverAndLoadExtensions(
		discover ? [...additionalExtensionPaths, ...(options.settingsExtensions ?? [])] : additionalExtensionPaths,
		cwd,
		new EventBus(),
		discover ? (options.disabledExtensionIds ?? []) : undefined,
		{ ambient: discover, includeAmbientHooks: false },
	);
	const { extensions, runtime, errors } = extensionsResult;
	const extensionRunner =
		extensions.length > 0
			? new ExtensionRunner(extensions, runtime, cwd, SessionManager.inMemory(cwd), modelRegistry)
			: undefined;

	try {
		for (const { path: extPath, error } of errors) {
			process.stderr.write(`Failed to load extension: ${extPath}: ${error}\n`);
		}
		// Mirror sdk.ts: drain pending provider registrations into the registry.
		const activeSources = extensions.map(extension => extension.path);
		modelRegistry.syncExtensionSources(activeSources);
		modelRegistry.clearSourceRegistrations(new Set(activeSources));
		for (const { name, config, sourceId } of runtime.pendingProviderRegistrations) {
			modelRegistry.registerProvider(name, config, sourceId);
		}
		runtime.pendingProviderRegistrations = [];
		// Discover runtime (extension) provider catalogs now that they are registered.
		await modelRegistry.refreshRuntimeProviders(options.refresh ? "online" : "online-if-uncached");

		for (const warning of modelRegistry.drainConfigWarnings()) {
			process.stderr.write(`${chalk.yellow(`Warning: ${warning}`)}\n`);
		}
		// A failed fetch otherwise looks identical to a provider with no models.
		for (const { provider, status, error } of modelRegistry.getDiscoveryFailures({
			runtimeOnly: !options.refresh,
		})) {
			const detail = error?.replace(/\s+/g, " ").trim();
			process.stderr.write(
				`${chalk.yellow(`Warning: ${provider} model discovery failed (${status}): ${detail}`)}\n`,
			);
		}
		render();
	} finally {
		await emitSessionShutdownEvent(extensionRunner);
	}
}

/**
 * Options for {@link runModelsListing}: render the catalog from a caller-supplied registry after loading
 * extensions (CLI `-e` paths and `settings.extensions`) and discovering their providers (issue #905).
 * The caller is responsible for refreshing built-in providers.
 */
export interface RunModelsListingOptions {
	modelRegistry: ModelRegistry;
	cwd: string;
	action?: ModelsListAction;
	pattern?: string;
	json?: boolean;
	/** Catalog kind to list; defaults to chat models. */
	kind?: ModelKind | "all";
	/** CLI-supplied extension paths (e.g. from `-e <path>`). */
	additionalExtensionPaths?: string[];
	/** Extension paths configured under `extensions:` in user settings. */
	settingsExtensions?: string[];
	/** Disabled extension ids from settings (`disabledExtensions`). */
	disabledExtensionIds?: string[];
	/** When true, exclude ambient factories and resolve only `additionalExtensionPaths`. */
	disableExtensionDiscovery?: boolean;
}

export async function runModelsListing(options: RunModelsListingOptions): Promise<void> {
	const action = options.action ?? "ls";
	await runWithModelExtensions({ ...options, refresh: action === "refresh" }, () => {
		renderProviderModels(
			options.modelRegistry,
			action,
			options.pattern,
			options.json ?? false,
			options.kind ?? "chat",
		);
	});
}

/**
 * Options for {@link runModelsRoles}: resolve every known role from a caller-supplied registry and settings
 * after loading extensions (CLI `-e` paths and `settings.extensions`) and discovering their providers.
 */
export interface RunModelsRolesOptions {
	modelRegistry: ModelRegistry;
	settings: Settings;
	cwd: string;
	json?: boolean;
	/** CLI-supplied extension paths (e.g. from `-e <path>`). */
	additionalExtensionPaths?: string[];
	/** Extension paths configured under `extensions:` in user settings. */
	settingsExtensions?: string[];
	/** Disabled extension ids from settings (`disabledExtensions`). */
	disabledExtensionIds?: string[];
	/** When true, exclude ambient factories and resolve only `additionalExtensionPaths`. */
	disableExtensionDiscovery?: boolean;
}

export async function runModelsRoles(options: RunModelsRolesOptions): Promise<void> {
	await runWithModelExtensions({ ...options, refresh: false }, () => {
		renderRoleSummaries(resolveRoleSummaries(options.settings, options.modelRegistry), options.json ?? false);
	});
}

/**
 * Entry point for the standalone `omp models` command: bootstraps auth storage, settings, and the
 * model registry, force/cache-refreshes built-in providers per action, then runs {@link runModelsListing}
 * or {@link runModelsRoles}.
 */
export async function runModelsCommand({ action, pattern, flags }: ModelsCommandArgs): Promise<void> {
	if (action === "find" && !pattern?.trim()) {
		process.stderr.write("`omp models find` requires a search substring, e.g. `omp models find minimax`\n");
		process.exitCode = 1;
		return;
	}
	if (action === "roles" && pattern !== undefined) {
		process.stderr.write("`omp models roles` takes no arguments\n");
		process.exitCode = 1;
		return;
	}

	const cwd = getProjectDir();
	const settings = await Settings.init({ cwd, configFiles: flags.config });
	const authStorage = await discoverAuthStorage(undefined, { settings });
	const refresh = action === "refresh";
	// Listing is metadata-only: never run `!command` API keys or headers. Only an
	// explicit `refresh` may mint command-backed credentials for live discovery.
	if (!refresh) setCommandConfigValuesEnabled(false);
	try {
		const modelRegistry = new ModelRegistry(authStorage);
		if (refresh && !flags.json && process.stderr.isTTY) {
			process.stderr.write("Refreshing models from all providers…\n");
		}
		await modelRegistry.refresh(
			refresh ? "online" : "online-if-uncached",
			refresh ? { refreshCommandCredentials: true } : undefined,
		);
		const extensionOptions = {
			modelRegistry,
			cwd,
			additionalExtensionPaths: flags.extensions ?? [],
			settingsExtensions: cfgExtensions.get(settings),
			disabledExtensionIds: cfgDisabledExtensions.get(settings),
			disableExtensionDiscovery: Boolean(flags.noExtensions),
		};
		if (action === "roles") {
			await runModelsRoles({ ...extensionOptions, settings, json: flags.json ?? false });
		} else {
			await runModelsListing({
				...extensionOptions,
				action,
				pattern,
				json: flags.json ?? false,
				kind: flags.kind ?? "chat",
			});
		}
	} finally {
		setCommandConfigValuesEnabled(true);
		authStorage.close();
	}
}

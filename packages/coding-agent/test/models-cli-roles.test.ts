import { describe, expect, it, spyOn } from "bun:test";
import * as path from "node:path";
import { type Api, AuthStorage, type Model } from "@oh-my-pi/pi-ai";
import {
	type ModelRoleSummary,
	renderRoleSummaries,
	resolveModelsArgs,
	resolveRoleSummaries,
	runModelsRoles,
} from "@oh-my-pi/pi-coding-agent/cli/models-cli";
import Models from "@oh-my-pi/pi-coding-agent/commands/models";
import { ModelRegistry } from "@oh-my-pi/pi-coding-agent/config/model-registry";
import { Settings } from "@oh-my-pi/pi-coding-agent/config/settings";
import type { ModelBrowserRegistry } from "@oh-my-pi/pi-coding-agent/modes/view-model/overlays/model-browser";
import { TempDir } from "@oh-my-pi/pi-utils";
import type { CliConfig } from "@oh-my-pi/pi-utils/cli";
import { testModel } from "./helpers/t-model-3";

async function captureStdout(action: () => unknown): Promise<string> {
	const output: string[] = [];
	const write = spyOn(process.stdout, "write").mockImplementation((chunk: string | Uint8Array) => {
		output.push(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8"));
		return true;
	});
	try {
		await action();
	} finally {
		write.mockRestore();
	}
	return output.join("").replace(/\u001b\[[0-9;]*m/g, "");
}

function roleRegistry(models: Model<Api>[], available: Model<Api>[] = models): ModelBrowserRegistry {
	return {
		getError: () => undefined,
		getAll: () => models,
		getAvailable: () => available,
	};
}

const HAIKU = testModel({ provider: "anthropic", id: "claude-haiku-5-5" });

function summariesByRole(summaries: readonly ModelRoleSummary[]): Map<string, ModelRoleSummary> {
	return new Map(summaries.map(summary => [summary.role, summary]));
}

describe("omp models roles", () => {
	it("parses the roles action and --json flag", async () => {
		const config: CliConfig = { bin: "omp", version: "test", commands: new Map() };
		const parsed = await new Models(["roles", "--json"], config).parse(Models);
		expect(parsed.args.action).toBe("roles");
		expect(parsed.flags.json).toBe(true);
		expect(resolveModelsArgs("roles", undefined)).toEqual({ action: "roles", pattern: undefined });
	});

	it("reports configured, auto-selected, session-dependent, and unresolved roles", () => {
		const settings = Settings.isolated({
			cycleOrder: ["review"],
			modelRoles: {
				smol: "anthropic/claude-haiku-5-5",
				default: "missing/model",
				image: "anthropic/claude-haiku-5-5",
			},
		});
		const roles = summariesByRole(resolveRoleSummaries(settings, roleRegistry([HAIKU])));

		expect(roles.get("smol")).toEqual({
			role: "smol",
			configured: "anthropic/claude-haiku-5-5",
			model: "anthropic/claude-haiku-5-5",
			source: "configured",
		});
		expect(roles.get("default")).toEqual({
			role: "default",
			configured: "missing/model",
			source: "unresolved",
		});
		// The image role only accepts image-kind models, so a chat model stays unresolved.
		expect(roles.get("image")).toEqual({
			role: "image",
			configured: "anthropic/claude-haiku-5-5",
			source: "unresolved",
		});
		expect(roles.get("tiny")).toMatchObject({ source: "auto-selected", model: "anthropic/claude-haiku-5-5" });
		expect(roles.get("plan")?.source).toBe("session-dependent");
		expect(roles.get("task")?.source).toBe("session-dependent");
		expect(roles.get("vision")?.source).toBe("session-dependent");
		expect(roles.get("review")).toEqual({ role: "review", source: "unresolved" });
	});

	it("auto-selects unassigned roles after configured roles are cleared", () => {
		const settings = Settings.isolated({ modelRoles: { smol: "anthropic/claude-haiku-5-5" } });
		settings.setModelRole("smol", undefined);
		const roles = summariesByRole(resolveRoleSummaries(settings, roleRegistry([HAIKU])));

		expect(roles.get("smol")).toEqual({
			role: "smol",
			model: "anthropic/claude-haiku-5-5",
			source: "auto-selected",
		});
		expect(roles.get("default")).toEqual({ role: "default", source: "session-dependent" });
	});

	it("renders JSON and a table with the same summaries", async () => {
		const settings = Settings.isolated({ modelRoles: { smol: "anthropic/claude-haiku-5-5" } });
		const summaries = resolveRoleSummaries(settings, roleRegistry([HAIKU]));

		const json = JSON.parse(await captureStdout(() => renderRoleSummaries(summaries, true)));
		expect(json).toEqual({ roles: summaries });

		const table = await captureStdout(() => renderRoleSummaries(summaries, false));
		expect(table).toContain("role");
		expect(table).toContain("configured");
		expect(table).toContain("source");
		expect(table).toContain("anthropic/claude-haiku-5-5");
		expect(table).toContain("session-dependent");
	});

	it("resolves roles from a real registry and loaded extensions", async () => {
		const tmp = await TempDir.create("models-roles-");
		const authStorage = await AuthStorage.create(":memory:");
		try {
			const modelsPath = path.join(tmp.path(), "models.yml");
			await Bun.write(
				modelsPath,
				JSON.stringify({
					providers: {
						"roles-test": {
							baseUrl: "https://example.com/v1",
							apiKey: "literal-test-key",
							api: "openai-completions",
							models: [
								{
									id: "claude-haiku-5-5",
									name: "Haiku 5.5",
									input: ["text"],
									contextWindow: 128000,
									maxTokens: 4096,
								},
							],
						},
					},
				}),
			);
			const modelRegistry = new ModelRegistry(authStorage, modelsPath);
			const output = await captureStdout(() =>
				runModelsRoles({
					modelRegistry,
					settings: Settings.isolated(),
					cwd: tmp.path(),
					json: true,
					disableExtensionDiscovery: true,
				}),
			);
			const roles = summariesByRole(JSON.parse(output).roles as ModelRoleSummary[]);
			expect(roles.get("smol")).toEqual({
				role: "smol",
				model: "roles-test/claude-haiku-5-5",
				source: "auto-selected",
			});
			expect(roles.get("default")).toEqual({ role: "default", source: "session-dependent" });
		} finally {
			authStorage.close();
			await tmp.remove();
		}
	});
});

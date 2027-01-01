import { describe, expect, it } from "bun:test";
import { redactMemoryTextFields, redactRememberWrite } from "../src/memory-backend/redact";

// Synthetic credential-shaped fixtures only; no accounts or configured secrets.
const FIRST = `npm_${"Ab12".repeat(8)}`;
const SECOND = `npm_${"Cd34".repeat(8)}`;

describe("memory metadata property-name redaction", () => {
	it("scrubs credential-shaped property names at every JSON nesting level", () => {
		const input = {
			content: "ordinary memory content",
			metadata: {
				nested: [{ [`lookup:${FIRST}`]: { note: `value ${SECOND}` }, ordinary: 42 }],
			},
		};
		const scrubbed = redactMemoryTextFields(input);
		expect(scrubbed).toEqual({
			content: "ordinary memory content",
			metadata: { nested: [{ "lookup:[REDACTED]": { note: "value [REDACTED]" }, ordinary: 42 }] },
		});
		// This is the same serialization boundary used for metadata_json.
		const serialized = JSON.stringify(scrubbed);
		expect(serialized).not.toContain(FIRST);
		expect(serialized).not.toContain(SECOND);
		expect(JSON.stringify(input)).toContain(FIRST);
	});

	it("preserves clean metadata keys and every value when redaction names collide", () => {
		const input = {
			metadata: {
				[FIRST]: "first synthetic entry",
				"[REDACTED]": "literal clean key",
				[SECOND]: "second synthetic entry",
				"[REDACTED] (2)": "another literal clean key",
			},
		};
		const scrubbed = redactMemoryTextFields(input);
		expect(scrubbed.metadata).toEqual({
			"[REDACTED]": "literal clean key",
			"[REDACTED] (2)": "another literal clean key",
			"[REDACTED] (3)": "first synthetic entry",
			"[REDACTED] (4)": "second synthetic entry",
		});
		expect(JSON.stringify(scrubbed)).not.toContain(FIRST);
		expect(JSON.stringify(scrubbed)).not.toContain(SECOND);
	});

	it("scrubs property names in the memory object and remember options before serialization", () => {
		const [memory, options] = redactRememberWrite(
			{ content: "unchanged", metadata: { [FIRST]: "memory metadata" } },
			{ metadata: { nested: { [SECOND]: "option metadata" } } },
		);
		expect(memory).toEqual({ content: "unchanged", metadata: { "[REDACTED]": "memory metadata" } });
		expect(options).toEqual({ metadata: { nested: { "[REDACTED]": "option metadata" } } });
	});

	it("returns the original object for ordinary metadata", () => {
		const input = { content: "safe", metadata: { nested: [{ name: "normal" }], count: 2 } };
		expect(redactMemoryTextFields(input)).toBe(input);
	});

	it("keeps prototype-like JSON properties as own data properties", () => {
		const input = {
			metadata: JSON.parse(`{"__proto__":{"note":"${FIRST}"},"${SECOND}":"renamed"}`) as Record<string, unknown>,
		};
		const scrubbed = redactMemoryTextFields(input);
		expect(Object.hasOwn(scrubbed.metadata, "__proto__")).toBe(true);
		expect(Object.getPrototypeOf(scrubbed.metadata)).toBe(Object.prototype);
		expect(scrubbed.metadata.__proto__).toEqual({ note: "[REDACTED]" });
		expect(scrubbed.metadata["[REDACTED]"]).toBe("renamed");
		expect(JSON.stringify(scrubbed)).not.toContain(FIRST);
		expect(JSON.stringify(scrubbed)).not.toContain(SECOND);
	});
});

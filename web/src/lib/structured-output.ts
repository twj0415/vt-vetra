import { Validator } from "@cfworker/json-schema";
import schemas from "../../../backend/internal/structured/schemas.json";

export type OutputContractId = keyof typeof schemas;
const validators = new WeakMap<object, Validator>();
const wrapperKeywords = new Set(["properties", "items", "additionalProperties"]);

export class StructuredOutputError extends Error {
    constructor(readonly reason: "structured_result_missing" | "structured_result_invalid_json" | "structured_result_schema_invalid" | "structured_tool_result_missing" | "structured_tool_result_duplicate", readonly contract: string, readonly field?: string) {
        const detail = reason === "structured_result_missing" ? "没有返回结果" : reason === "structured_tool_result_missing" ? "没有返回指定的工具结果" : reason === "structured_tool_result_duplicate" ? "返回了重复或无关的工具结果" : reason === "structured_result_invalid_json" ? "需要完整 JSON 对象，返回内容可能损坏或被截断" : `字段${field ? ` ${field}` : ""}缺失、类型或取值范围不符合约定`;
        super(`模型结果格式错误（${contract}）：${detail}`);
        this.name = "StructuredOutputError";
    }
}

export function outputSchema(id: OutputContractId): Record<string, unknown> { return schemas[id]; }

export function parseStructuredJson(raw: string, contract: string): Record<string, unknown> {
    let text = raw.trim();
    if (!text) throw new StructuredOutputError("structured_result_missing", contract);
    const fence = text.match(/^```(?:json)?\s*\r?\n([\s\S]*?)\r?\n```$/i);
    if (fence) text = fence[1].trim();
    let value: unknown;
    try { value = JSON.parse(text); } catch { throw new StructuredOutputError("structured_result_invalid_json", contract); }
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new StructuredOutputError("structured_result_invalid_json", contract);
    return value as Record<string, unknown>;
}

export function validateStructuredValue(value: unknown, schema: Record<string, unknown>, contract: string): void {
    let validator = validators.get(schema);
    if (!validator) {
        validator = new Validator(schema);
        validators.set(schema, validator);
    }
    const result = validator.validate(value);
    if (!result.valid) {
        const error = result.errors.find((item) => !wrapperKeywords.has(item.keyword)) ?? result.errors[0];
        const location = error?.instanceLocation;
        const missing = error?.keyword === "required" ? error.error.match(/^Instance does not have required property "(.*)"\.$/)?.[1] : undefined;
        const field = `${location?.slice(1) ?? ""}${missing ? `/${missing.replaceAll("~", "~0").replaceAll("/", "~1")}` : ""}`;
        throw new StructuredOutputError("structured_result_schema_invalid", contract, field || undefined);
    }
}

export function parseOutputContract<T>(raw: string, id: OutputContractId): T {
    const value = parseStructuredJson(raw, id);
    validateStructuredValue(value, outputSchema(id), id);
    return value as T;
}

export function parseStructuredToolResult(response: { content?: string; toolCalls: Array<{ name?: string; arguments?: string; function?: { name: string; arguments: string } }> }, tool: { name: string; parameters: Record<string, unknown> }, allowTextResult = false): Record<string, unknown> {
    const calls = response.toolCalls.map(call => call.function || { name: call.name, arguments: call.arguments });
    const matching = calls.filter(call => call.name === tool.name);
    if (calls.length > 1 || (calls.length && matching.length !== 1)) throw new StructuredOutputError("structured_tool_result_duplicate", tool.name);
    if (!matching.length && !allowTextResult) throw new StructuredOutputError("structured_tool_result_missing", tool.name);
    const value = parseStructuredJson(matching[0]?.arguments || (allowTextResult ? response.content || "" : ""), tool.name);
    validateStructuredValue(value, tool.parameters, tool.name);
    return value;
}

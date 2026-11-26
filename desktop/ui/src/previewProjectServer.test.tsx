// @vitest-environment node
import { Readable } from "node:stream";
import { EventEmitter } from "node:events";
import type { IncomingMessage, ServerResponse } from "node:http";
import { expect, it, vi } from "vitest";
import { handlePreviewProject } from "../previewProjectServer";
import { requestBoardAssist, requestBoardModelList } from "../previewOpenAi";

const headers = { host: "127.0.0.1:5183", origin: "http://127.0.0.1:5183", "sec-fetch-site": "same-origin",
  "x-voice-bridge": "preview", "content-type": "application/json" };
const runId = "310aa418-228e-4405-ba46-ea6aa3572975";

async function request(body: string, overrides: Record<string, unknown> = {}, value: unknown = "snx_temp_fixture") {
  const req = Object.assign(Readable.from([Buffer.from(body)]), {
    headers, method: "POST", socket: { remoteAddress: "127.0.0.1" }, ...overrides,
  });
  const res = Object.assign(new EventEmitter(), { writeHead: vi.fn(), end: vi.fn() });
  const run = vi.fn().mockResolvedValue(value);
  await handlePreviewProject(req as unknown as IncomingMessage, res as unknown as ServerResponse, run);
  return { status: res.writeHead.mock.calls[0][0], headers: res.writeHead.mock.calls[0][1],
    data: JSON.parse(res.end.mock.calls[0][0]), run };
}

it("issues one uncached token for a same-origin preview POST", async () => {
  const result = await request('{"action":"board_speech_key"}');
  expect(result.status).toBe(200);
  expect(result.headers["Cache-Control"]).toBe("no-store");
  expect(result.headers).not.toHaveProperty("Access-Control-Allow-Origin");
  expect(result.run.mock.calls).toEqual([[{ action: "board_speech_key" }]]);
});

it.each([
  { method: "GET" }, { method: "OPTIONS" }, { socket: { remoteAddress: "::1" } },
  { headers: { ...headers, host: "other.local:5183" } }, { headers: { ...headers, origin: "http://localhost:7777" } },
  { headers: { ...headers, "x-voice-bridge": "" } }, { headers: { ...headers, "sec-fetch-site": "cross-site" } },
  { headers: { ...headers, "content-type": "text/plain" } },
])("rejects requests outside the local preview contract", async overrides => {
  const result = await request('{"action":"board_speech_key"}', overrides);
  expect(result.status).toBe(403);
  expect(result.run).not.toHaveBeenCalled();
});

it.each(['{"action":"read_key"}', '{"action":["project_key"]}', '{"action":"board_speech_key","path":"unrelated"}',
  '{"action":"save_project_key","value":"snx_proj_demo"}', '{"action":"save_project_key","value":"snx_proj_demo••••"}',
  '{"action":"save_project_key","value":"snx_temp_fixture"}', "invalid", "null", "a".repeat(15001)])(
  "rejects invalid or oversized key operations", async body => {
    const result = await request(body);
    expect(result.status).toBeGreaterThanOrEqual(400);
    expect(result.run).not.toHaveBeenCalled();
  });

it("returns the masked label without returning the stored credential", async () => {
  const result = await request('{"action":"openai_key"}', {}, "sk-fixture-••••");
  expect(result.status).toBe(200);
  expect(result.data).toEqual({ value: "sk-fixture-••••" });
  expect(result.run.mock.calls).toEqual([[{ action: "openai_key" }]]);
});

it("allows only a same-origin project-key removal with no path or other arguments", async () => {
  const body = '{"action":"remove_project_key"}';
  const accepted = await request(body, {}, null);
  expect(accepted.status).toBe(200);
  expect(accepted.data).toEqual({ value: null });
  expect(accepted.run).toHaveBeenCalledOnce();
  for (const rejected of [
    await request('{"action":"remove_project_key","path":"other.key"}'),
    await request(body, { headers: { ...headers, origin: "http://localhost:7777" } }),
  ]) {
    expect(rejected.status).toBeGreaterThanOrEqual(400);
    expect(rejected.run).not.toHaveBeenCalled();
  }
});

it.each([
  { action: "read_openai_key" },
  { action: "openai_key", value: "extra" },
  { action: "list_board_models", endpoint: "https://example.com" },
  { action: "remove_openai_key", path: "key" },
  { action: "save_openai_key", value: "sk-demo\nkey-line" },
  { action: "assist_board", mode: "icon", text: " ", context: "" },
  { action: "assist_board", mode: "icon", text: "a".repeat(601), context: "" },
  { action: "assist_board", mode: "icon", text: "archivo", context: "a".repeat(1801) },
  { action: "assist_board", mode: "icon", text: "archivo", context: "", endpoint: "https://example.com" },
  { action: "assist_board", mode: "icon", text: "archivo", context: "", model: "unlisted" },
  { action: "assist_board", mode: "icon", text: "archivo", context: "", model: null },
  { action: "assist_board", mode: "icon", text: "archivo", context: "", effort: null },
  { action: "assist_board", mode: "icon", text: "archivo", context: "", model: "gpt-6.2-sol", effort: "none" },
  { action: "assist_board", mode: "icon", text: "archivo", context: "", effort: "max" },
  { action: "assist_board", mode: "icon", text: "archivo", context: "", model: "gpt-6-luna", endpoint: "https://example.com" },
  { action: "assist_board", mode: "icon", text: "archivo", context: "", icons: ["https://example.com/icon.svg"] },
  { action: "assist_board", mode: "icon", text: "archivo", context: "", icons: ["aws:made-up-service"] },
  { action: "assist_board", run_id: "invalid", mode: "icon", text: "archivo", context: "" },
])("rejects unsafe OpenAI operations at the local route", async body => {
  const result = await request(JSON.stringify(body.action === "assist_board" ? { run_id: runId, ...body } : body));
  expect(result.status).toBe(400);
  expect(result.run).not.toHaveBeenCalled();
});

const modelReply = (plan: unknown, status = "completed") => new Response(JSON.stringify({
  status, output: [{ type: "reasoning" }, { type: "message", role: "assistant",
    content: [{ type: "output_text", text: JSON.stringify(plan) }] }],
}));
const fixtureKey = "sk-fixture-project";
const iconRequest = { mode: "icon" as const, text: "cola administrada de Amazon", context: "",
  icons: ["aws:amazon-simple-queue-service"] };

it("loads available models through the fixed Models API and filters incompatible IDs", async () => {
  const items = ["gpt-6.2-sol", "gpt-6.2-sol", "gpt-6.2-astra-2026-10-10", "gpt-image-1", "gpt-6.2-sol-modified"];
  const provider = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify({ data: items.map(id => ({ id })) })));
  const ids = await requestBoardModelList(fixtureKey, provider);
  expect(ids).toEqual(["gpt-6.2-astra-2026-10-10", "gpt-6.2-sol"]);
  expect(provider).toHaveBeenCalledExactlyOnceWith("https://api.openai.com/v1/models", expect.objectContaining({
    redirect: "error", headers: { Authorization: `Bearer ${fixtureKey}` },
  }));
  const result = await request('{"action":"list_board_models"}', {}, ids);
  expect(result.status).toBe(200);
  expect(result.data).toEqual({ value: ids });
  expect(result.run).toHaveBeenCalledExactlyOnceWith({ action: "list_board_models" });
});

it("uses the selected model and effort on the preview route and Responses request", async () => {
  const input = { ...iconRequest, model: "gpt-6.1-terra-2026-10-10", effort: "medium" };
  const plan = { icon: "aws:amazon-simple-queue-service", nodes: [], edges: [] };
  const result = await request(JSON.stringify({ action: "assist_board", run_id: runId, ...input }), {}, plan);
  expect(result.status).toBe(200);
  expect(result.run).toHaveBeenCalledExactlyOnceWith({ action: "assist_board", run_id: runId, ...input }, expect.any(AbortSignal));

  const provider = vi.fn<typeof fetch>().mockResolvedValue(modelReply(plan));
  await expect(requestBoardAssist(fixtureKey, input, provider)).resolves.toEqual(plan);
  const payload = JSON.parse(String(provider.mock.calls[0][1]?.body));
  expect(payload).toMatchObject({ model: input.model, reasoning: { effort: "medium" }, max_output_tokens: 4096 });
  expect(JSON.parse(payload.input)).not.toHaveProperty("model");
  expect(JSON.parse(payload.input)).not.toHaveProperty("effort");
});

it("aborts the provider fetch when the preview client disconnects", async () => {
  const req = Object.assign(Readable.from([Buffer.from(JSON.stringify({ action: "assist_board", run_id: runId, ...iconRequest }))]), {
    headers, method: "POST", socket: { remoteAddress: "127.0.0.1" },
  });
  const res = Object.assign(new EventEmitter(), { writeHead: vi.fn(), end: vi.fn() });
  const provider = vi.fn<typeof fetch>().mockImplementation((_url, options) => new Promise((_resolve, reject) => {
    options?.signal?.addEventListener("abort", () => reject(options.signal?.reason), { once: true });
  }));
  const run = vi.fn((_request, signal?: AbortSignal) => requestBoardAssist(fixtureKey, iconRequest, provider, signal));
  const handled = handlePreviewProject(req as unknown as IncomingMessage, res as unknown as ServerResponse, run);
  await vi.waitFor(() => expect(provider).toHaveBeenCalledOnce());
  res.emit("close");
  await handled;
  expect(provider.mock.calls[0][1]?.signal?.aborted).toBe(true);
  expect(res.writeHead).not.toHaveBeenCalled();
  expect(res.listenerCount("close")).toBe(0);
});

it("sends text to the fixed Responses API and returns only the validated result", async () => {
  const plan = { icon: "aws:amazon-simple-queue-service", nodes: [], edges: [] };
  const provider = vi.fn<typeof fetch>().mockResolvedValue(modelReply(plan));
  await expect(requestBoardAssist(fixtureKey, iconRequest, provider)).resolves.toEqual(plan);
  const [url, options] = provider.mock.calls[0];
  expect(url).toBe("https://api.openai.com/v1/responses");
  expect(options).toMatchObject({ method: "POST", redirect: "error",
    headers: { Authorization: `Bearer ${fixtureKey}` } });
  const payload = JSON.parse(String(options?.body));
  expect(payload).toMatchObject({ model: "gpt-5-mini", reasoning: { effort: "low" }, max_output_tokens: 1400,
    store: false, text: { format: { strict: true } } });
  expect(JSON.parse(payload.input)).toMatchObject({
    mode: iconRequest.mode, text: iconRequest.text, context: iconRequest.context,
    icons: expect.arrayContaining([expect.objectContaining({ id: plan.icon, provider: "aws" })]),
  });
  expect(payload.text.format.schema.$defs.icon.enum).toContain(plan.icon);
  expect(payload.text.format.schema.$defs.icon.enum).not.toContain("oci:object-storage");
  expect(payload.text.format.schema.required).toContain("groups");
  expect(payload).not.toHaveProperty("tools");
  expect(String(options?.body)).not.toContain(fixtureKey);
});

it("returns a clarification only for a diagram plan with no edits", async () => {
  const plan = { icon: null, nodes: [], edges: [], clarification: "Which function should receive the file?" };
  const request = { ...iconRequest, mode: "diagram" as const };
  const reply = (extra = {}) => vi.fn<typeof fetch>().mockResolvedValue(modelReply({ ...plan, ...extra }));
  await expect(requestBoardAssist(fixtureKey, request, reply())).resolves.toEqual(plan);
  await expect(requestBoardAssist(fixtureKey, iconRequest, reply())).rejects.toThrow();
  await expect(requestBoardAssist(fixtureKey, request, reply({ edges: [{ from: "A", to: "B" }] }))).rejects.toThrow();
});

it("accepts explicit boundaries in a diagram and rejects them in icon mode", async () => {
  const plan = { icon: null, nodes: [], edges: [], groups: [{ label: "Región de Chicago", members: ["AIDP", "Object Storage"] }] };
  const provider = vi.fn<typeof fetch>().mockImplementation(async () => modelReply(plan));
  await expect(requestBoardAssist(fixtureKey, { ...iconRequest, mode: "diagram" }, provider)).resolves.toEqual(plan);
  await expect(requestBoardAssist(fixtureKey, iconRequest, provider)).rejects.toThrow("valid board suggestion");
  const invalid = vi.fn<typeof fetch>().mockResolvedValue(modelReply({ ...plan, groups: [{ label: "Chicago", members: [] }] }));
  await expect(requestBoardAssist(fixtureKey, { ...iconRequest, mode: "diagram" }, invalid)).rejects.toThrow("valid board suggestion");
});

it.each([
  { icon: "https://example.com/image.svg", nodes: [], edges: [] },
  { icon: "oci:object-storage", nodes: [], edges: [] },
  { icon: "aws:amazon-simple-queue-service", nodes: [{ label: "Unexpected", icon: null }], edges: [] },
  { icon: "aws:amazon-simple-queue-service", nodes: [], edges: [], key: "untrusted" },
])("rejects provider output outside the allowlist and selected mode", async plan => {
  const provider = vi.fn<typeof fetch>().mockResolvedValue(modelReply(plan));
  await expect(requestBoardAssist(fixtureKey, iconRequest, provider)).rejects.toThrow("valid board suggestion");
});

it("does not return provider error content", async () => {
  const provider = vi.fn<typeof fetch>().mockResolvedValue(new Response("provider-only diagnostic", { status: 401 }));
  await expect(requestBoardAssist(fixtureKey, iconRequest, provider)).rejects.toThrow("Check the OpenAI API key");
});

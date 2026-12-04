import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { classify } from "./mock-ai.mjs";

const html = await readFile(new URL("./index.html", import.meta.url));
const MODEL_TIMEOUT_MS = 300;
const TRIAGE_TOPICS = new Set(["delivery", "pricing", "other"]);
const MANUAL_REVIEW = { status: "manual_review", topic: null, draft: null };

function json(response, status, body) {
  response.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  response.end(JSON.stringify(body));
}

/**
 * Проверяет, что в строке есть хотя бы один непробельный символ.
 * @param {unknown} value
 * @returns {value is string}
 */
function isNonBlankString(value) {
  return typeof value === "string" && value.trim().length > 0;
}

/**
 * Извлекает текст заявки из тела запроса.
 * @param {import("node:http").IncomingMessage} request
 */
async function readTriageText(request) {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  const body = Buffer.concat(chunks).toString("utf8");

  /** @type {unknown} */
  let submission;
  try {
    submission = JSON.parse(body);
  } catch {
    return null;
  }

  if (!submission || typeof submission !== "object" || !("text" in submission)) return null;
  return isNonBlankString(submission.text) ? submission.text : null;
}

/**
 * Возвращает проверенный ответ модели или передаёт заявку на ручной разбор.
 * @param {string} text
 */
async function buildTriageResult(text) {
  /** @type {unknown} */
  let result;
  try {
    const modelOutput = await classify(text, { signal: AbortSignal.timeout(MODEL_TIMEOUT_MS) });
    result = JSON.parse(modelOutput);
  } catch {
    return MANUAL_REVIEW;
  }

  if (result && typeof result === "object" && "topic" in result && "draft" in result) {
    const { topic, draft } = result;
    if (typeof topic === "string" && TRIAGE_TOPICS.has(topic) && isNonBlankString(draft)) {
      return { status: "ready", topic, draft };
    }
  }
  return MANUAL_REVIEW;
}

/**
 * Проверяет запрос перед обращением к модели и отправляет результат разбора.
 * @param {import("node:http").IncomingMessage} request
 * @param {import("node:http").ServerResponse} response
 */
async function handleTriage(request, response) {
  const text = await readTriageText(request);
  if (text === null) return json(response, 400, { status: "invalid_input" });

  const result = await buildTriageResult(text);
  return json(response, 200, result);
}

export const server = createServer(async (request, response) => {
  if (request.method === "GET" && request.url === "/") {
    response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    response.end(html);
    return;
  }
  if (request.method !== "POST" || request.url !== "/api/triage") {
    return json(response, 404, { status: "not_found" });
  }
  try {
    await handleTriage(request, response);
  } catch {
    json(response, 500, { status: "server_error" });
  }
}).listen(Number(process.env.PORT || 3000), "127.0.0.1");

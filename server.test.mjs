import assert from "node:assert/strict";
import { once } from "node:events";
import { after, test } from "node:test";

const configuredPort = process.env.PORT;
process.env.PORT = "0";
const { server } = await import("./server.mjs");
if (configuredPort === undefined) delete process.env.PORT;
else process.env.PORT = configuredPort;

after(() => new Promise((resolve, reject) => {
  server.close((error) => error ? reject(error) : resolve());
}));

if (!server.listening) await once(server, "listening");
const address = server.address();
assert.ok(address && typeof address !== "string");
const triageUrl = `http://127.0.0.1:${address.port}/api/triage`;

const manualReview = { status: "manual_review", topic: null, draft: null };

/**
 * Отправляет тело запроса в запущенный HTTP-сервер.
 * @param {string} body
 */
function submitTriage(body) {
  return fetch(triageUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body,
    signal: AbortSignal.timeout(3_000),
  });
}

/** Проверяет, что сервер завершает запрос до окончания задержки модели. */
test("Таймаут возвращает ручной разбор до ответа модели", async () => {
  const startedAt = performance.now();
  const response = await submitTriage(JSON.stringify({ text: "[timeout]" }));
  const result = await response.json();
  const elapsedMs = performance.now() - startedAt;

  assert.equal(response.status, 200);
  assert.deepEqual(result, manualReview);
  assert.ok(elapsedMs < 1_200, `Ответ получен через ${Math.round(elapsedMs)} мс`);
});

for (const marker of ["[error]", "[bad-json]", "[bad-topic]", "[empty-draft]"]) {
  /** Проверяет ответ для ручного разбора при сбое модели или неверном результате. */
  test(`Ручной разбор при сбое ${marker}`, async () => {
    const response = await submitTriage(JSON.stringify({ text: marker }));

    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), manualReview);
  });
}

for (const [text, topic] of [
  ["Когда будет доставка?", "delivery"],
  ["Какова стоимость доставки?", "pricing"],
  ["Где найти номер заказа?", "other"],
]) {
  /** Проверяет, что допустимая тема и черновик доходят до клиента. */
  test(`Сервер возвращает тему ${topic} и черновик`, async () => {
    const response = await submitTriage(JSON.stringify({ text }));

    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
      status: "ready",
      topic,
      draft: "Спасибо за обращение. Уточним детали заявки.",
    });
  });
}

for (const [description, body] of [
  ["пустое тело", ""],
  ["ошибка в JSON", '{"text":'],
  ["отсутствие поля text", "{}"],
  ["пустая строка", '{"text":""}'],
  ["пробелы в строке", JSON.stringify({ text: " \n\t " })],
  ["число вместо строки", '{"text":42}'],
  ["null вместо объекта", "null"],
  ["массив вместо объекта", '[{"text":"Заявка"}]'],
]) {
  /** Проверяет код HTTP и тело ответа для некорректного запроса. */
  test(`Сервер отклоняет некорректный запрос (${description})`, async () => {
    const response = await submitTriage(body);

    assert.equal(response.status, 400);
    assert.deepEqual(await response.json(), { status: "invalid_input" });
  });
}

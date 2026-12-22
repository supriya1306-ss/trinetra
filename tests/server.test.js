import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import fs from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import app from '../backend/server.js';

let server;
let baseURL;
const uploadDirectory = path.resolve('uploads');

async function createPng() {
  return sharp({
    create: { width: 48, height: 32, channels: 3, background: { r: 90, g: 130, b: 170 } }
  }).png().toBuffer();
}

before(async () => {
  server = app.listen(0);
  await new Promise(resolve => server.once('listening', resolve));
  baseURL = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
});

test('GET /api/health returns status, uptime, and timestamp', async () => {
  const response = await fetch(`${baseURL}/api/health`);
  const body = await response.json();

  assert.equal(response.status, 200);
  assert.equal(body.status, 'ok');
  assert.ok(Number.isFinite(body.uptime) && body.uptime > 0);
  assert.ok(Number.isFinite(Date.parse(body.timestamp)));
});

test('CORS allows a local static development server origin', async () => {
  const response = await fetch(`${baseURL}/api/health`, {
    headers: { Origin: 'http://localhost:5500' }
  });

  assert.equal(response.headers.get('access-control-allow-origin'), 'http://localhost:5500');
});

test('unsupported upload MIME types return 400 JSON', async () => {
  const form = new FormData();
  form.set('file', new Blob(['not an image'], { type: 'application/pdf' }), 'document.pdf');

  const response = await fetch(`${baseURL}/api/detect/media`, { method: 'POST', body: form });
  const body = await response.json();

  assert.equal(response.status, 400);
  assert.match(body.error, /Unsupported file type/);
});

test('oversized uploads return 413 JSON', async () => {
  const form = new FormData();
  form.set('file', new Blob([new Uint8Array(10 * 1024 * 1024 + 1)], { type: 'image/png' }), 'large.png');

  const response = await fetch(`${baseURL}/api/detect/media`, { method: 'POST', body: form });
  const body = await response.json();

  assert.equal(response.status, 413);
  assert.match(body.error, /File too large/);
});

test('missing report content returns 400 JSON', async () => {
  const response = await fetch(`${baseURL}/api/report`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ notes: 'Missing required content' })
  });
  const body = await response.json();

  assert.equal(response.status, 400);
  assert.match(body.error, /text or a URL/);
});

test('JSON upload returns forensic signals and deletes its temporary file', async () => {
  const filesBefore = (await fs.readdir(uploadDirectory)).sort();
  const form = new FormData();
  form.set('file', new Blob([await createPng()], { type: 'image/png' }), 'sample.png');

  const response = await fetch(`${baseURL}/api/detect/media`, { method: 'POST', body: form });
  const body = await response.json();

  assert.equal(response.status, 200);
  assert.ok(body.riskScore >= 0 && body.riskScore <= 100);
  assert.ok(['likely_authentic', 'needs_review', 'likely_manipulated_or_ai'].includes(body.verdict));
  assert.ok(body.confidence >= 0 && body.confidence <= 1);
  assert.ok(body.signals.length > 0);
  assert.equal(body.stages.length, 4);
  assert.deepEqual((await fs.readdir(uploadDirectory)).sort(), filesBefore);
});

test('SSE upload emits progress and a structured completion result', async () => {
  const form = new FormData();
  form.set('file', new Blob([await createPng()], { type: 'image/png' }), 'stream.png');

  const response = await fetch(`${baseURL}/api/detect/media/stream`, { method: 'POST', body: form });
  const body = await response.text();

  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /text\/event-stream/);
  assert.equal((body.match(/event: progress/g) || []).length, 4);
  assert.match(body, /event: complete/);
  assert.match(body, /"riskScore":/);
});

test('valid text heuristic request returns the expected JSON structure', async () => {
  const response = await fetch(`${baseURL}/api/detect`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text: 'According to the report, the source is https://example.com.' })
  });
  const body = await response.json();

  assert.equal(response.status, 200);
  assert.equal(body.risk, 'low');
  assert.equal(typeof body.score, 'number');
  assert.ok(Array.isArray(body.signals));
  assert.ok(Array.isArray(body.recommendations));
});
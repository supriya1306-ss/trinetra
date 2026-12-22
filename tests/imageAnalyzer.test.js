import assert from 'node:assert/strict';
import { test } from 'node:test';
import sharp from 'sharp';
import { analyzeImage } from '../backend/services/imageAnalyzer.js';

test('image analyzer returns a bounded, explainable result for generated PNG data', async () => {
  const buffer = await sharp({
    create: { width: 48, height: 32, channels: 3, background: { r: 90, g: 130, b: 170 } }
  }).png().toBuffer();
  const result = await analyzeImage(buffer, { mimetype: 'image/png', originalname: 'sample.png' });

  assert.ok(result.riskScore >= 0 && result.riskScore <= 100);
  assert.ok(['likely_authentic', 'needs_review', 'likely_manipulated_or_ai'].includes(result.verdict));
  assert.ok(result.confidence >= 0 && result.confidence <= 1);
  assert.ok(result.signals.length > 0);
  assert.equal(result.mode, 'local_forensics');
  assert.equal(result.sha256.length, 64);
  assert.equal(result.stages.length, 3);
  assert.ok(result.signals.every(signal => 'name' in signal && 'status' in signal && 'weight' in signal && 'detail' in signal && 'value' in signal));
});
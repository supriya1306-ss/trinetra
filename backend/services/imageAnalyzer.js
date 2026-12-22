import { createHash } from 'node:crypto';
import exifr from 'exifr';
import sharp from 'sharp';

const SAMPLE_EDGE = 512;

function readMagicType(buffer) {
  if (buffer.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) return 'image/jpeg';
  if (buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return 'image/png';
  if (buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
  return 'application/octet-stream';
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function mean(values) {
  return values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : 0;
}

function variance(values) {
  const average = mean(values);
  return mean(values.map(value => (value - average) ** 2));
}

function addSignal(signals, name, status, weight, detail, value) {
  signals.push({ name, status, weight, detail, value });
}

function calculatePixels(raw, width, height, channels) {
  const edges = [];
  const channelSums = [0, 0, 0];
  const channelSquares = [0, 0, 0];
  const channelProducts = [0, 0, 0];
  let clipped = 0;
  let saturated = 0;
  const count = width * height;

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const offset = (y * width + x) * channels;
      const rgb = [raw[offset], raw[offset + 1], raw[offset + 2]];
      for (let channel = 0; channel < 3; channel++) {
        channelSums[channel] += rgb[channel];
        channelSquares[channel] += rgb[channel] ** 2;
        if (rgb[channel] <= 2 || rgb[channel] >= 253) clipped++;
      }
      if (Math.max(...rgb) - Math.min(...rgb) > 160) saturated++;
      if (x + 1 < width && y + 1 < height) {
        const right = offset + channels;
        const below = offset + width * channels;
        const horizontal = Math.abs(rgb[0] - raw[right]) + Math.abs(rgb[1] - raw[right + 1]) + Math.abs(rgb[2] - raw[right + 2]);
        const vertical = Math.abs(rgb[0] - raw[below]) + Math.abs(rgb[1] - raw[below + 1]) + Math.abs(rgb[2] - raw[below + 2]);
        edges.push((horizontal + vertical) / 6);
      }
    }
  }

  const channelMeans = channelSums.map(sum => sum / count);
  const channelVariances = channelSquares.map((sum, index) => Math.max(0, sum / count - channelMeans[index] ** 2));
  const channelStd = channelVariances.map(Math.sqrt);
  const channelStdSpread = Math.max(...channelStd) - Math.min(...channelStd);

  return {
    edgeEnergy: mean(edges),
    channelStdSpread,
    clippedRatio: clipped / (count * 3),
    saturatedRatio: saturated / count
  };
}

async function queryVisionAdapter(buffer) {
  const endpoint = process.env.VISION_API_URL;
  const apiKey = process.env.VISION_API_KEY;
  if (!endpoint || !apiKey) return null;

  const response = await fetch(endpoint, {
    method: 'POST',
    signal: AbortSignal.timeout(8000),
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({ imageBase64: buffer.toString('base64') })
  });
  if (!response.ok) throw new Error(`Vision provider returned HTTP ${response.status}`);

  const result = await response.json();
  const manipulationScore = Number(result.manipulationScore);
  if (!Number.isFinite(manipulationScore) || manipulationScore < 0 || manipulationScore > 1) {
    throw new Error('Vision provider must return manipulationScore between 0 and 1.');
  }
  return {
    score: manipulationScore,
    confidence: clamp(Number(result.confidence) || 0.5, 0, 1),
    model: String(result.model || 'external-vision-provider')
  };
}

export async function analyzeImage(buffer, { mimetype, originalname = '', onStage = () => {} } = {}) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) throw new Error('Image data is empty.');

  const stages = [];
  const runStage = async (id, name, task) => {
    const started = performance.now();
    const value = await task();
    const stage = { id, name, latencyMs: Number((performance.now() - started).toFixed(2)), status: 'complete' };
    stages.push(stage);
    onStage(stage);
    return value;
  };

  const integrity = await runStage('validation', 'File and magic-byte validation', async () => {
    const detectedType = readMagicType(buffer);
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(mimetype) || detectedType !== mimetype) {
      const error = new Error('Image content does not match an allowed image MIME type.');
      error.statusCode = 400;
      throw error;
    }
    return { detectedType };
  });

  const { hash, metadata, exif } = await runStage('provenance', 'SHA-256 and metadata scan', async () => {
    const hash = createHash('sha256').update(buffer).digest('hex');
    let imageMetadata;
    try {
      imageMetadata = await sharp(buffer, { limitInputPixels: 40000000 }).metadata();
    } catch {
      const error = new Error('The uploaded image could not be decoded.');
      error.statusCode = 400;
      throw error;
    }
    const tags = await exifr.parse(buffer).catch(() => null) || {};
    return { hash, metadata: imageMetadata, exif: tags };
  });

  const signals = [];
  const camera = [exif.Make, exif.Model].filter(Boolean).join(' ').trim();
  addSignal(
    signals,
    'Camera metadata',
    camera ? 'present' : 'missing',
    camera ? 0 : 7,
    camera ? `Camera tags identify ${camera}. Metadata can be edited.` : 'No camera make/model tags were found; this is common for exports and does not prove synthesis.',
    camera || 'not found'
  );

  const software = String(exif.Software || exif.CreatorTool || exif.ProcessingSoftware || '');
  const syntheticTool = /photoshop|gimp|midjourney|dall.?e|stable diffusion|firefly/i.test(software);
  addSignal(
    signals,
    'Editing software metadata',
    syntheticTool ? 'flagged' : software ? 'present' : 'not_found',
    syntheticTool ? 16 : 0,
    software ? `Embedded software tag: ${software}. Software tags indicate editing/export history, not authorship.` : 'No software tag was present.',
    software || 'not found'
  );

  const dateValue = exif.DateTimeOriginal || exif.CreateDate || exif.ModifyDate;
  const parsedDate = dateValue ? new Date(dateValue) : null;
  const anomalousDate = parsedDate && (!Number.isFinite(parsedDate.getTime()) || parsedDate.getTime() > Date.now() + 86400000 || parsedDate.getUTCFullYear() < 1970);
  addSignal(
    signals,
    'Timestamp consistency',
    anomalousDate ? 'flagged' : dateValue ? 'plausible' : 'missing',
    anomalousDate ? 10 : 0,
    anomalousDate ? 'Embedded capture timestamp is invalid or unexpectedly in the future.' : 'No obvious timestamp anomaly detected; tags are not independently verified.',
    dateValue ? String(dateValue) : 'not found'
  );

  const width = metadata.width || 0;
  const height = metadata.height || 0;
  const aspectRatio = width && height ? width / height : 0;
  const bytesPerPixel = width && height ? buffer.length / (width * height) : 0;
  const extension = originalname.toLowerCase().split('.').pop();
  const expectedExtensions = { 'image/jpeg': ['jpg', 'jpeg'], 'image/png': ['png'], 'image/webp': ['webp'] };
  const extensionMismatch = extension && !expectedExtensions[mimetype]?.includes(extension);
  const ratioAnomaly = aspectRatio > 4 || aspectRatio < 0.25;

  addSignal(signals, 'Container and extension', extensionMismatch ? 'flagged' : 'consistent', extensionMismatch ? 12 : 0,
    extensionMismatch ? 'Filename extension does not match validated image content.' : `Magic bytes confirm ${integrity.detectedType}.`, `${mimetype}; ${extension || 'no extension'}`);
  addSignal(signals, 'Aspect ratio', ratioAnomaly ? 'outlier' : 'typical', ratioAnomaly ? 7 : 0,
    ratioAnomaly ? 'Image dimensions have an unusually wide or tall aspect ratio.' : 'Image aspect ratio is within the broad expected range.', `${width}x${height} (${aspectRatio.toFixed(3)})`);
  addSignal(signals, 'Byte-size to resolution', bytesPerPixel < 0.03 || bytesPerPixel > 20 ? 'outlier' : 'typical', bytesPerPixel < 0.03 || bytesPerPixel > 20 ? 5 : 0,
    'This coarse ratio is format- and content-dependent; it is a weak triage signal only.', `${bytesPerPixel.toFixed(3)} bytes/pixel`);

  const pixelMetrics = await runStage('pixels', 'Pixel, ELA proxy, and frequency analysis', async () => {
    const { data: originalPixels, info } = await sharp(buffer, { limitInputPixels: 40000000 })
      .rotate().resize({ width: SAMPLE_EDGE, height: SAMPLE_EDGE, fit: 'inside', withoutEnlargement: true })
      .removeAlpha().toColourspace('srgb').raw().toBuffer({ resolveWithObject: true });
    const recompressed = await sharp(buffer, { limitInputPixels: 40000000 })
      .rotate().resize({ width: info.width, height: info.height, fit: 'fill' }).jpeg({ quality: 88 }).toBuffer();
    const recompressedPixels = await sharp(recompressed).removeAlpha().toColourspace('srgb').raw().toBuffer();
    const differences = [];
    const patchMeans = [];
    for (let index = 0; index < originalPixels.length; index += 3) {
      const diff = (Math.abs(originalPixels[index] - recompressedPixels[index]) +
        Math.abs(originalPixels[index + 1] - recompressedPixels[index + 1]) +
        Math.abs(originalPixels[index + 2] - recompressedPixels[index + 2])) / 3;
      differences.push(diff);
    }
    const patchSize = 16;
    const patchWidth = Math.ceil(info.width / patchSize);
    const patchHeight = Math.ceil(info.height / patchSize);
    for (let py = 0; py < patchHeight; py++) {
      for (let px = 0; px < patchWidth; px++) {
        const patch = [];
        for (let y = py * patchSize; y < Math.min(info.height, (py + 1) * patchSize); y++) {
          for (let x = px * patchSize; x < Math.min(info.width, (px + 1) * patchSize); x++) {
            const pixelIndex = y * info.width + x;
            patch.push(mean(differences.slice(pixelIndex, pixelIndex + 1)));
          }
        }
        if (patch.length) patchMeans.push(mean(patch));
      }
    }
    const elaMean = mean(differences);
    const elaVariance = variance(differences);
    const patchThreshold = mean(patchMeans) + Math.sqrt(variance(patchMeans));
    const highVariancePatchRatio = patchMeans.filter(value => value > patchThreshold).length / Math.max(1, patchMeans.length);
    return {
      elaMean,
      elaVariance,
      highVariancePatchRatio,
      ...calculatePixels(originalPixels, info.width, info.height, info.channels)
    };
  });

  addSignal(signals, 'ELA proxy patch variation', pixelMetrics.highVariancePatchRatio > 0.35 ? 'elevated' : 'within_range', pixelMetrics.highVariancePatchRatio > 0.35 ? 10 : 0,
    'JPEG re-compression differences are summarized across small regions. This is not a validated splice detector.', `${(pixelMetrics.highVariancePatchRatio * 100).toFixed(1)}% high-variance patches; mean diff ${pixelMetrics.elaMean.toFixed(2)}; variance ${pixelMetrics.elaVariance.toFixed(2)}`);
  addSignal(signals, 'High-frequency edge energy', pixelMetrics.edgeEnergy < 2 ? 'very_smooth' : 'present', pixelMetrics.edgeEnergy < 2 ? 8 : 0,
    'Estimated from neighboring-pixel gradients on a bounded image sample; smoothness varies naturally by scene.', pixelMetrics.edgeEnergy.toFixed(2));
  addSignal(signals, 'RGB channel spread', pixelMetrics.channelStdSpread < 2 ? 'uniform' : 'varied', pixelMetrics.channelStdSpread < 2 ? 5 : 0,
    'Compares channel standard deviations; uniform channels are weak evidence and can occur in real imagery.', pixelMetrics.channelStdSpread.toFixed(2));
  addSignal(signals, 'Clipped color distribution', pixelMetrics.clippedRatio > 0.2 ? 'elevated' : 'within_range', pixelMetrics.clippedRatio > 0.2 ? 5 : 0,
    'Share of sampled RGB values near black or white clipping.', `${(pixelMetrics.clippedRatio * 100).toFixed(1)}% clipped; ${(pixelMetrics.saturatedRatio * 100).toFixed(1)}% highly saturated pixels`);

  const aggregationStarted = performance.now();
  let riskPoints = clamp(15 + signals.reduce((total, signal) => total + signal.weight, 0), 0, 100);
  let mode = 'local_forensics';
  let confidence = 0.38;
  const visionURL = process.env.VISION_API_URL;
  const visionKey = process.env.VISION_API_KEY;
  if (visionURL && visionKey) {
    try {
      const model = await queryVisionAdapter(buffer);
      riskPoints = clamp(riskPoints * 0.5 + model.score * 100 * 0.5, 0, 100);
      mode = `hybrid:${model.model}`;
      confidence = clamp(0.5 * confidence + 0.5 * model.confidence, 0, 0.95);
      addSignal(signals, 'External model score', 'available', 0,
        'Provider score is fused equally with local heuristic risk; it is not a calibrated probability.', `${model.score.toFixed(3)} (${model.model})`);
    } catch (error) {
      addSignal(signals, 'External model adapter', 'unavailable', 0,
        'Remote model failed; local analysis was retained.', error.message);
    }
  }

  const riskScore = Math.round(riskPoints);
  const verdict = riskScore >= 60 ? 'likely_manipulated_or_ai' : riskScore >= 35 ? 'needs_review' : 'likely_authentic';
  confidence = Number(clamp(confidence + Math.min(0.2, Math.abs(riskScore - 50) / 250), 0.1, 0.95).toFixed(2));
  const aggregationLatencyMs = Number((performance.now() - aggregationStarted).toFixed(2));

  return {
    sha256: hash,
    riskScore,
    verdict,
    confidence,
    aggregationLatencyMs,
    mode,
    dimensions: { width, height },
    signals,
    stages
  };
}

export { readMagicType };
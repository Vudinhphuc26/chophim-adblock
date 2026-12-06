/**
 * Pure HLS (.m3u8) media playlist ad-stripping utility for Chợ Phim AdBlock.
 * Removes stitched ad blocks (such as Chợ Phim's KK green mid-roll segments)
 * while preserving legitimate movie segments.
 */

const DISCONTINUITY_TAG = "#EXT-X-DISCONTINUITY";
const ENDLIST_TAG = "#EXT-X-ENDLIST";
const KEY_NONE_RE = /^#EXT-X-KEY:(?:[^,]*,)*METHOD=NONE(?:,|$)/i;
const KEY_METHOD_RE = /^#EXT-X-KEY:(?:[^,]*,)*METHOD=([^,\s]+)/i;
const EXTINF_RE = /^#EXTINF:([0-9]+(?:\.[0-9]+)?)/i;
const KK_AD_URI_RE = /(?:^|https?:\/\/[^/]+)\/v\d+\//i;
const EXPLICIT_AD_TOKEN_RE = /\/(?:adjump|ad_ts|ads_hls|qc_hls|preroll|midroll)\//i;

function getSegmentOrigin(uri, playlistUrl = "") {
  const trimmed = uri.trim();
  if (!trimmed) return "";

  try {
    if (playlistUrl && /^https?:\/\//i.test(playlistUrl)) {
      return new URL(trimmed, playlistUrl).origin;
    }
    if (/^https?:\/\//i.test(trimmed)) {
      return new URL(trimmed).origin;
    }
  } catch {
    // Fall back to empty origin for relative URIs without playlistUrl
  }
  return "";
}

function getRootHost(origin) {
  if (!origin) return "";
  try {
    const host = new URL(origin).hostname.toLowerCase();
    const parts = host.split(".");
    return parts.length >= 2 ? parts.slice(-2).join(".") : host;
  } catch {
    return "";
  }
}

function isSegmentUriLine(line) {
  const trimmed = line.trim();
  return Boolean(trimmed) && !trimmed.startsWith("#");
}

function parseSegments(lines, playlistUrl) {
  const segments = [];
  let currentKeyMethod = "NONE";
  let pendingDuration = 0;
  let totalDuration = 0;
  let encryptedDuration = 0;
  const originCounts = new Map();

  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (!trimmed) continue;

    if (trimmed.startsWith("#")) {
      const keyMatch = KEY_METHOD_RE.exec(trimmed);
      if (keyMatch) {
        currentKeyMethod = keyMatch[1].toUpperCase();
      }
      const extinfMatch = EXTINF_RE.exec(trimmed);
      if (extinfMatch) {
        pendingDuration = Number.parseFloat(extinfMatch[1]) || 0;
      }
      continue;
    }

    const dur = pendingDuration;
    pendingDuration = 0;
    const segOrigin = getSegmentOrigin(trimmed, playlistUrl);
    segments.push({
      lineIndex: i,
      uri: trimmed,
      duration: dur,
      keyMethod: currentKeyMethod,
      origin: segOrigin,
    });

    totalDuration += dur;
    if (currentKeyMethod !== "NONE") {
      encryptedDuration += dur;
    }
    if (segOrigin) {
      originCounts.set(segOrigin, (originCounts.get(segOrigin) || 0) + 1);
    }
  }

  let dominantOrigin = null;
  if (segments.length >= 20) {
    let topOrigin = null;
    let topCount = 0;
    for (const [orig, count] of originCounts.entries()) {
      if (count > topCount) {
        topOrigin = orig;
        topCount = count;
      }
    }
    if (topOrigin && topCount / segments.length >= 0.75) {
      dominantOrigin = topOrigin;
    }
  }

  return {
    segments,
    totalDuration,
    hasEncryptedMain: totalDuration > 0 && encryptedDuration >= totalDuration * 0.5,
    dominantOrigin,
  };
}

function buildCandidateBlocks(lines) {
  const discIndices = [];
  let endListIdx = -1;

  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (trimmed === DISCONTINUITY_TAG) {
      discIndices.push(i);
    } else if (trimmed === ENDLIST_TAG && endListIdx === -1) {
      endListIdx = i;
    }
  }

  const blocks = [];
  for (let k = 0; k < discIndices.length - 1; k++) {
    blocks.push({ startIdx: discIndices[k], endIdx: discIndices[k + 1] });
  }
  if (discIndices.length > 0 && endListIdx > discIndices[discIndices.length - 1]) {
    blocks.push({ startIdx: discIndices[discIndices.length - 1], endIdx: endListIdx });
  }
  return blocks;
}

function shouldStripBlock(lines, startIdx, endIdx, meta, playlistUrl) {
  let hasMethodNoneTag = false;
  let hasKkAdUri = false;
  let segCount = 0;
  let blockDuration = 0;
  let pendingDur = 0;
  let allForeignOrigin = true;
  let allExplicitAdToken = true;

  for (let i = startIdx + 1; i < endIdx; i++) {
    const trimmed = lines[i].trim();
    if (!trimmed) continue;

    if (trimmed.startsWith("#")) {
      if (KEY_NONE_RE.test(trimmed)) {
        hasMethodNoneTag = true;
      }
      const extinfMatch = EXTINF_RE.exec(trimmed);
      if (extinfMatch) {
        pendingDur = Number.parseFloat(extinfMatch[1]) || 0;
      }
      continue;
    }

    segCount += 1;
    blockDuration += pendingDur;
    pendingDur = 0;

    if (KK_AD_URI_RE.test(trimmed)) {
      hasKkAdUri = true;
    }
    if (!EXPLICIT_AD_TOKEN_RE.test(trimmed)) {
      allExplicitAdToken = false;
    }
    if (
      !meta.dominantOrigin ||
      getRootHost(getSegmentOrigin(trimmed, playlistUrl)) === getRootHost(meta.dominantOrigin)
    ) {
      allForeignOrigin = false;
    }
  }

  if (segCount === 0) {
    return { match: false, duration: 0 };
  }

  // Rule 1: Exact Chợ Phim KK signature (#EXT-X-KEY:METHOD=NONE + /v<N>/ segment path)
  if (hasMethodNoneTag && hasKkAdUri) {
    return { match: true, duration: blockDuration };
  }

  // Rule 2: Safe multi-server stitch heuristic
  const passesDurationBounds =
    meta.totalDuration >= 180 &&
    blockDuration > 1 &&
    blockDuration <= 90 &&
    blockDuration < meta.totalDuration * 0.2;

  if (passesDurationBounds) {
    const isForeignOrigin = Boolean(meta.dominantOrigin) && allForeignOrigin;
    const isUnencryptedInEncrypted = meta.hasEncryptedMain && hasMethodNoneTag;
    const isExplicitAdPath = allExplicitAdToken;

    if (isForeignOrigin || isUnencryptedInEncrypted || isExplicitAdPath) {
      return { match: true, duration: blockDuration };
    }
  }

  return { match: false, duration: 0 };
}

export function stripHlsAds(playlistText, playlistUrl = "") {
  if (
    typeof playlistText !== "string" ||
    !playlistText.includes("#EXTM3U") ||
    !playlistText.includes("#EXTINF:") ||
    playlistText.includes("#EXT-X-STREAM-INF")
  ) {
    return { text: playlistText, removedBlocks: 0, removedSeconds: 0 };
  }

  const eol = playlistText.includes("\r\n") ? "\r\n" : "\n";
  const lines = playlistText.split(/\r?\n/);
  const meta = parseSegments(lines, playlistUrl);
  const candidateBlocks = buildCandidateBlocks(lines);

  if (candidateBlocks.length === 0) {
    return { text: playlistText, removedBlocks: 0, removedSeconds: 0 };
  }

  const firstSegLineIdx = meta.segments.length > 0 ? meta.segments[0].lineIndex : Infinity;
  const removeIndices = new Set();
  let removedBlocks = 0;
  let removedSeconds = 0;

  for (const { startIdx, endIdx } of candidateBlocks) {
    const verdict = shouldStripBlock(lines, startIdx, endIdx, meta, playlistUrl);
    if (!verdict.match) continue;

    removedBlocks += 1;
    removedSeconds += verdict.duration;

    const isLeadingPreroll = firstSegLineIdx > startIdx && firstSegLineIdx < endIdx;
    const inclusiveEnd =
      isLeadingPreroll && lines[endIdx].trim() === DISCONTINUITY_TAG ? endIdx : endIdx - 1;

    for (let idx = startIdx; idx <= inclusiveEnd; idx++) {
      removeIndices.add(idx);
    }
  }

  if (removedBlocks === 0) {
    return { text: playlistText, removedBlocks: 0, removedSeconds: 0 };
  }

  const filtered = [];
  for (let i = 0; i < lines.length; i++) {
    if (removeIndices.has(i)) continue;
    const trimmed = lines[i].trim();
    if (
      trimmed === DISCONTINUITY_TAG &&
      filtered.length > 0 &&
      filtered[filtered.length - 1].trim() === DISCONTINUITY_TAG
    ) {
      continue;
    }
    filtered.push(lines[i]);
  }

  // Remove any trailing #EXT-X-DISCONTINUITY immediately before #EXT-X-ENDLIST
  const cleaned = [];
  for (let i = 0; i < filtered.length; i++) {
    const trimmed = filtered[i].trim();
    const nextTrimmed = i + 1 < filtered.length ? filtered[i + 1].trim() : "";
    if (trimmed === DISCONTINUITY_TAG && nextTrimmed === ENDLIST_TAG) {
      continue;
    }
    cleaned.push(filtered[i]);
  }

  return {
    text: cleaned.join(eol),
    removedBlocks,
    removedSeconds: Math.round(removedSeconds * 10) / 10,
  };
}

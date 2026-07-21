const assert = require("node:assert/strict");

const {
  analyzeHlsPlaylist,
  buildSafeRequestHeaders,
  isDirectMediaResource,
  isPlaylistResource,
  isSegmentFallbackAllowed,
  isTsSegmentResource
} = require("../background.js");

const master = [
  "#EXTM3U",
  "#EXT-X-STREAM-INF:BANDWIDTH=1280000",
  "media_0.m3u8"
].join("\n");
const masterAnalysis = analyzeHlsPlaylist(master, {
  url: "https://example.test/master.m3u8",
  contentType: "application/vnd.apple.mpegurl"
});
assert.equal(masterAnalysis.isValidHls, true);
assert.equal(masterAnalysis.hasStreamInf, true);
assert.equal(masterAnalysis.hasEndList, false);
assert.equal(masterAnalysis.segmentCount, 0);

const media = [
  "#EXTM3U",
  "#EXT-X-TARGETDURATION:10",
  "#EXTINF:10,",
  "0001.ts",
  "#EXTINF:8.5,",
  "0002.ts",
  "#EXT-X-ENDLIST"
].join("\n");
const mediaAnalysis = analyzeHlsPlaylist(media, {
  url: "https://example.test/media.m3u8",
  contentType: "application/vnd.apple.mpegurl"
});
assert.equal(mediaAnalysis.isValidHls, true);
assert.equal(mediaAnalysis.hasEndList, true);
assert.equal(mediaAnalysis.segmentCount, 2);
assert.equal(mediaAnalysis.totalDurationSeconds, 18.5);

assert.equal(isPlaylistResource({ url: "https://example.test/a.m3u8", contentType: "" }), true);
assert.equal(isDirectMediaResource({ url: "https://example.test/a.mp4?token=1", contentType: "" }), true);
assert.equal(isDirectMediaResource({ url: "https://example.test/a.bin", contentType: "video/mp4" }), true);
assert.equal(isTsSegmentResource({ url: "https://example.test/0001.ts?token=1", contentType: "" }), true);
assert.equal(isTsSegmentResource({ url: "https://example.test/0001.bin", contentType: "video/mp2t" }), true);
assert.equal(isSegmentFallbackAllowed({ processingMode: "full", testDurationSeconds: null }), false);
assert.equal(isSegmentFallbackAllowed({ processingMode: "test_2min", testDurationSeconds: 120 }), true);

const headers = buildSafeRequestHeaders({
  Referer: "https://study.xiaoe-tech.com/",
  "User-Agent": "UA",
  Cookie: "secret=1",
  Authorization: "Bearer secret",
  Origin: "https://study.xiaoe-tech.com",
  "X-Other": "ignored"
});
assert.deepEqual(headers, {
  referer: "https://study.xiaoe-tech.com/",
  "user-agent": "UA",
  origin: "https://study.xiaoe-tech.com"
});

console.log("background analysis tests ok");

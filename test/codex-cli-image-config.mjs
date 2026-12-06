import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import { verifyCliImageConfigArchive } from '../src/codex-cli-image-config.mjs';

const config = Buffer.from(JSON.stringify({ os: 'linux', architecture: 'amd64', rootfs: { type: 'layers', diff_ids: [] } }));
const digest = createHash('sha256').update(config).digest('hex'), expected = 'sha256:' + digest;
function tar(entries) {
  const parts = [];
  for (const [name, bytes] of entries) {
    const body = Buffer.from(bytes), header = Buffer.alloc(512);
    header.write(name); header.write(body.length.toString(8).padStart(11, '0') + '\0', 124);
    header[156] = 48; header.write('ustar\0', 257); header.fill(32, 148, 156);
    const checksum = header.reduce((sum, byte) => sum + byte, 0);
    header.write(checksum.toString(8).padStart(6, '0') + '\0 ', 148);
    parts.push(header, body, Buffer.alloc((512 - body.length % 512) % 512));
  }
  return Buffer.concat([...parts, Buffer.alloc(1024)]);
}
const source = bytes => Readable.from((function* () {
  for (let offset = 0; offset < bytes.length; offset += 73) yield bytes.subarray(offset, offset + 73);
})());
const entries = name => [[name, config], ['layer.tar', Buffer.alloc(4097)], ['manifest.json', JSON.stringify([{ Config: name, Layers: ['layer.tar'] }])]];
for (const name of [`${digest}.json`, `blobs/sha256/${digest}`]) await verifyCliImageConfigArchive(source(tar(entries(name))), expected);
const name = `blobs/sha256/${digest}`;
await assert.rejects(verifyCliImageConfigArchive(source(tar(entries(name))), 'sha256:' + 'a'.repeat(64)));
await assert.rejects(verifyCliImageConfigArchive(source(tar([[name, Buffer.from('changed')], entries(name)[2]])), expected));
await assert.rejects(verifyCliImageConfigArchive(source(tar([[name, config], ['manifest.json', JSON.stringify([{ Config: 'other.json' }])]])), expected));
await assert.rejects(verifyCliImageConfigArchive(source(tar([[name, config]])), expected));
await assert.rejects(verifyCliImageConfigArchive(source(tar([...entries(name), ['manifest.json', '[]']])), expected));
await assert.rejects(verifyCliImageConfigArchive(source(tar(entries(name)).subarray(0, 700)), expected));
await assert.rejects(verifyCliImageConfigArchive(source(tar([[name, config], ['manifest.json', 'x'.repeat(1024 ** 2 + 1)]])), expected));
console.log('CLI_IMAGE_CONFIG_PASS classic/OCI tar; chunk boundaries; config digest binding; manifest/config mismatch; missing/duplicate/truncated/oversized metadata rejected');

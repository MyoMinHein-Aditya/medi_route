// Writes live speeds into Valhalla's traffic.tar, which the router reads while running.
// Layout (valhalla/baldr/traffictile.h, version 3): one tar member per map tile, a 32 byte header,
// then one 64 bit record per road edge. An edge id holds its tile in the low 25 bits, its index above.
import { closeSync, openSync, readSync, writeSync } from 'node:fs';

const VERSION = 3;
const HEADER = 32;
const TILE_MASK = (1n << 25n) - 1n;

/** One speed for the whole edge. `null` means "no live data"; 0 would mean closed and is never used. */
export function encodeSpeed(kph) {
  if (kph === null) return 0n;
  const encoded = BigInt(Math.min(126, Math.max(1, Math.round(kph / 2))));
  return encoded | (encoded << 7n) | (255n << 28n);
}

export function openTrafficTar(path) {
  const fd = openSync(path, 'r+');
  const tiles = new Map();
  const tar = Buffer.alloc(512);
  const header = Buffer.alloc(HEADER);
  for (let at = 0; readSync(fd, tar, 0, 512, at) === 512 && tar[0];) {
    const name = tar.toString('utf8', 0, 100).replace(/\0.*$/s, '');
    const size = Number.parseInt(tar.toString('utf8', 124, 136), 8);
    if (name.endsWith('.gph')) {
      readSync(fd, header, 0, HEADER, at + 512);
      const version = header.readUInt32LE(20);
      if (version !== VERSION) {
        closeSync(fd);
        throw new Error(`unsupported traffic tile version ${version}`);
      }
      tiles.set(header.readBigUInt64LE(0), { offset: at + 512, edges: header.readUInt32LE(16) });
    }
    at += 512 + Math.ceil(size / 512) * 512;
  }

  const record = Buffer.alloc(8);
  return {
    tileCount: tiles.size,
    write(edgeId, kph) {
      const id = BigInt(edgeId);
      const tile = tiles.get(id & TILE_MASK);
      const index = Number(id >> 25n);
      if (!tile || index >= tile.edges) return false;
      record.writeBigUInt64LE(encodeSpeed(kph));
      writeSync(fd, record, 0, 8, tile.offset + HEADER + 8 * index);
      return true;
    },
    clearAll() {
      for (const { offset, edges } of tiles.values()) {
        writeSync(fd, Buffer.alloc(8 * edges), 0, 8 * edges, offset + HEADER);
      }
    },
    close: () => closeSync(fd),
  };
}
